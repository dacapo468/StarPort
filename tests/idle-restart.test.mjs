import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, writeFile, utimes, rm } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { canRestart,waitForIdle,readHubSnapshot,readRestartStatus,acquireRestartLock,scheduleIdleRestart,stopServer } from '../scripts/restart-when-idle.mjs';
import { createHub } from '../src/server.mjs';
const root=process.cwd(),sample=active=>({health:{app:'harness-hub',root},state:{active}});
test('idle updater waits through busy runs and API failures; validates the server root',async()=>{
  assert.equal(canRestart(sample(['running']),root),false);assert.equal(canRestart(sample([]),root),true);
  assert.equal(canRestart({...sample([]),state:{active:[],collaboration:{jobId:'remote-agent-job'}}},root),false);
  assert.equal(canRestart({health:{app:'other',root},state:{active:[]}},root),false);
  assert.equal(canRestart({...sample([]),workflows:{running:[{id:'r_between_stages'}]}},root),false);
  assert.equal(canRestart({...sample([]),workflows:{running:[]}},root),true);assert.equal(canRestart({...sample([]),workflows:null},root),true);
  assert.equal(canRestart({...sample([]),profiles:{profiles:[{connection:{jobId:'account-job'}}]}},root),false);
  assert.equal(canRestart({...sample([]),profiles:{profiles:[{connection:{jobId:null}}]}},root),true);
  assert.equal(canRestart({...sample([]),profiles:{}},root),false);
  assert.equal(canRestart({...sample([]),workflows:{}},root),false);
  const sequence=[sample(['sample-task']),sample([]),new Error('offline'),sample([]),sample(['current-coding-turn']),sample([]),sample([]),sample([])];
  let reads=0,waits=0;
  await waitForIdle(async()=>{const item=sequence[reads++];if(item instanceof Error)throw item;return item;},{root,wait:async()=>{waits++;},maxChecks:sequence.length});
  assert.equal(reads,8);assert.equal(waits,7);
});

test('idle snapshot includes every account worker and refuses to restart when its status cannot be checked',async t=>{
  let unavailable=false;
  const original=globalThis.fetch;t.after(()=>globalThis.fetch=original);
  globalThis.fetch=async url=>{
    const path=new URL(url).pathname;
    if(path==='/api/runtime/status')return {ok:false,status:404};
    const data=path==='/health'?{app:'harness-hub',root}:path==='/api/state'?{active:[]}:path==='/api/workflows/state'?{running:[]}:{profiles:[{connection:{jobId:'other-account-task'}}]};
    return {ok:!(unavailable&&path==='/api/collaboration/profiles'),status:unavailable&&path==='/api/collaboration/profiles'?503:200,
      json:async()=>data,text:async()=>'<meta name="hub-token" content="fixture-token">'};
  };
  const snapshot=await readHubSnapshot('http://127.0.0.1:9999',root);
  assert.equal(canRestart(snapshot,root),false);
  unavailable=true;await assert.rejects(readHubSnapshot('http://127.0.0.1:9999',root),/Cannot confirm account worker state/);
});

test('restart lock respects a fresh empty lock but reclaims a stale empty lock left by an interrupted watcher',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'starport-lock-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const lockFile=join(dir,'idle-restart.lock');
  await writeFile(lockFile,'');
  assert.equal(await acquireRestartLock(dir),null);
  const old=new Date(Date.now()-15000);
  await utimes(lockFile,old,old);
  const release=await acquireRestartLock(dir);
  assert.equal(typeof release,'function');
  await release();
});

test('only a verified, outdated watcher that is waiting for idle can be superseded',async t=>{
  const data=await mkdtemp(join(tmpdir(),'starport-reclaim-'));
  t.after(()=>rm(data,{recursive:true,force:true}));
  const lockFile=join(data,'idle-restart.lock'),statusFile=join(data,'subagent-update.json');
  const lock={pid:process.pid+1,id:'old-watcher'};
  const status={pid:process.pid,watcherPid:lock.pid,lockId:lock.id,state:'waiting-for-idle'};
  const scriptMtimeMs=42;
  let running=true,terminations=0;
  const options={scriptMtimeMs,supersedeOutdated:true,alive:pid=>pid===lock.pid&&running,force:async pid=>{
    assert.equal(pid,lock.pid);terminations++;running=false;
  }};
  for(const [owner,proof,serverPid] of [
    [{...lock,scriptMtimeMs},status,process.pid],
    [lock,{...status,lockId:'different'},process.pid],
    [lock,{...status,watcherPid:process.pid},process.pid],
    [lock,{...status,pid:lock.pid},process.pid],
    [lock,status,lock.pid],
    [lock,{...status,state:'restarting'},process.pid]
  ]){
    await writeFile(lockFile,JSON.stringify(owner));
    await writeFile(statusFile,JSON.stringify(proof));
    await writeFile(join(data,'server.json'),JSON.stringify({pid:serverPid}));
    assert.equal(await acquireRestartLock(data,options),null);
    assert.deepEqual(JSON.parse(await readFile(lockFile,'utf8')),owner);
  }
  assert.equal(terminations,0);
  await writeFile(statusFile,JSON.stringify(status));
  const release=await acquireRestartLock(data,options);
  assert.equal(release.supersededPid,lock.pid);
  assert.equal(terminations,1);
  assert.deepEqual(JSON.parse(await readFile(lockFile,'utf8')),{pid:process.pid,id:release.id,scriptMtimeMs});
  await release.verifyLock();
  await writeFile(lockFile,JSON.stringify(lock));
  await assert.rejects(release.verifyLock(),{lockLost:true});
  await release();
  assert.deepEqual(JSON.parse(await readFile(lockFile,'utf8')),lock);
});

test('force ownership can take over a same-version watcher as it returns to waiting',async t=>{
  const data=await mkdtemp(join(tmpdir(),'starport-force-lock-'));
  t.after(()=>rm(data,{recursive:true,force:true}));
  const lock={pid:process.pid+1,id:'waiting',scriptMtimeMs:42};
  const lockFile=join(data,'idle-restart.lock'),statusFile=join(data,'subagent-update.json');
  const status={pid:process.pid,watcherPid:lock.pid,lockId:lock.id,state:'waiting-for-idle'};
  let alive=true,terminated=0;
  const options={scriptMtimeMs:42,supersedeWaiting:true,alive:pid=>pid===lock.pid&&alive,
    force:pid=>{assert.equal(pid,lock.pid);terminated++;alive=false;}};
  const writeStatus=proof=>writeFile(statusFile,JSON.stringify(proof));
  await writeFile(lockFile,JSON.stringify(lock));
  await writeStatus(status);
  await writeFile(join(data,'server.json'),JSON.stringify({pid:lock.pid}));
  assert.equal(await acquireRestartLock(data,options),null);
  await writeFile(join(data,'server.json'),JSON.stringify({pid:process.pid}));
  await writeStatus({...status,lockId:'different'});
  assert.equal(await acquireRestartLock(data,options),null);
  assert.equal(terminated,0);
  await writeStatus({...status,state:'restarting'});
  const takeover=acquireRestartLock(data,options);
  await delay(75);
  await writeStatus(status);
  const release=await takeover;
  assert.equal(release.supersededPid,lock.pid);
  assert.equal(terminated,1);
  await release();
});

test('shutdown requires both local tokens, rejects every busy state and acknowledges before closing',async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),'starport-shutdown-'));
  let closePromise,shutdowns=0;
  const hub=createHub({dataDir,port:0,mobilePort:0,mobileOptions:{scan:()=>({lan:[{name:'Fixture',ip:'192.168.1.10'}]}),probe:async()=>({})},
    onShutdown:()=>{shutdowns++;return closePromise=hub.close();}});
  t.after(async()=>{await (closePromise||hub.close());await rm(dataDir,{recursive:true,force:true});});
  const port=await hub.listen();
  const base='http://127.0.0.1:'+port;
  const {shutdownToken}=JSON.parse(await readFile(join(dataDir,'server.json'),'utf8'));
  assert.match(shutdownToken,/^[0-9a-f]{64}$/);
  for(const path of ['/health','/','/server.json','/.data/server.json']){
    const response=await fetch(base+path);
    assert.ok(!(await response.text()).includes(shutdownToken),path);
  }
  const headers={'X-Hub-Token':hub.token,'X-Shutdown-Token':shutdownToken};
  const shutdown=(extra=headers,address=base)=>fetch(address+'/api/internal/shutdown',{method:'POST',headers:extra});
  assert.equal((await shutdown({'X-Shutdown-Token':shutdownToken})).status,401);
  assert.equal((await shutdown({'X-Hub-Token':hub.token})).status,403);
  assert.equal((await shutdown({...headers,'X-Shutdown-Token':'z'.repeat(64)})).status,403);
  assert.equal((await shutdown({...headers,Origin:'https://example.invalid'})).status,403);

  await hub.mobileLink.update({enabled:true});
  const remote='http://127.0.0.1:'+hub.mobileServer.address().port;
  const pair=await hub.mobileLink.issuePairing();
  const paired=await hub.mobileLink.pair({code:pair.code,deviceName:'Phone',platform:'android'},'127.0.0.1');
  assert.equal((await shutdown({...headers,'X-Starport-Device':paired.deviceToken},remote)).status,403);
  for(const active of [hub.runner.active,hub.workflows.runs,hub.workflows.starting]){
    if(active instanceof Set)active.add('busy');else active.set('busy',{});
    try{assert.equal((await shutdown()).status,409);}finally{active.delete('busy');}
  }
  const desktop=t.mock.method(hub.desktopLink,'status',()=>({jobId:'busy'}));
  try{assert.equal((await shutdown()).status,409);}finally{desktop.mock.restore();}
  const profile=t.mock.method(hub.profiles,'status',()=>({profiles:[{connection:{jobId:'busy'}}]}));
  try{assert.equal((await shutdown()).status,409);}finally{profile.mock.restore();}
  assert.equal(shutdowns,0);
  const response=await shutdown();
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{ok:true});
  assert.equal(shutdowns,1);
  await closePromise;
  assert.equal(hub.server.listening,false);
});

test('Windows tray actions share idle scheduling and require confirmation for active work or online phones',async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),'starport-tray-server-')),scheduled=[];
  let closed;
  const hub=createHub({dataDir,port:0,mobilePort:0,hasCoreUpdate:()=>true,
    mobileOptions:{scan:()=>({lan:[{name:'Fixture',ip:'192.168.1.10'}]}),probe:async()=>({})},
    scheduleRestart:(...args)=>{scheduled.push(args);return 42;},onShutdown:()=>closed=hub.close()});
  t.after(async()=>{await (closed||hub.close());await rm(dataDir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+await hub.listen();
  const config=JSON.parse(await readFile(join(dataDir,'server.json'),'utf8'));
  const endpoint='/api/internal/windows-desktop';
  const token={'X-Shutdown-Token':config.shutdownToken};
  const action=(name,confirmed,headers=token)=>fetch(base+endpoint,{method:'POST',
    headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({action:name,confirmed})});
  assert.equal((await fetch(base+endpoint)).status,403);
  assert.equal((await action('exit',true,{...token,Origin:base})).status,403);
  const initial=await fetch(base+endpoint,{headers:token}).then(r=>r.json());
  assert.equal(initial.updateAvailable,true);
  assert.equal(initial.mobileOnline,0);
  hub.workflows.starting.add('fixture');
  const waiting=await action('restart');
  assert.equal(waiting.status,202);
  assert.equal((await waiting.json()).restart.state,'waiting-for-idle');
  assert.deepEqual(scheduled[0].at(-1),{immediate:false});
  assert.equal((await action('force')).status,409);
  const active=await action('exit');
  assert.equal(active.status,409);
  assert.equal((await active.json()).busyCount,1);
  hub.workflows.starting.delete('fixture');
  await hub.mobileLink.update({enabled:true});
  const pair=await hub.mobileLink.issuePairing();
  await hub.mobileLink.pair({code:pair.code,deviceName:'Fixture phone',platform:'android'},'127.0.0.1');
  const remote='http://127.0.0.1:'+hub.mobileServer.address().port;
  assert.equal((await fetch(remote+endpoint,{headers:token})).status,403);
  const phone=await action('exit');
  assert.equal(phone.status,409);
  assert.equal((await phone.json()).mobileOnline,1);
  assert.equal((await action('exit',true)).status,200);
  await closed;
  assert.equal(hub.server.listening,false);
  assert.equal(hub.mobileServer.listening,false);
  assert.deepEqual(JSON.parse(await readFile(join(dataDir,'windows-desktop-stop.json'),'utf8')),
    {pid:config.pid,startedAt:config.startedAt});
});

test('only a strict force flag can shut down with active work and an in-flight write',async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),'starport-force-shutdown-'));
  let shutdowns=0;
  const hub=createHub({dataDir,port:0,mobilePort:0,onShutdown:()=>{shutdowns++;},
    mobileOptions:{scan:()=>({lan:[{name:'Fixture',ip:'192.168.1.10'}]}),probe:async()=>({})}});
  t.after(async()=>{
    hub.runner.active.clear();hub.workflows.runs.clear();hub.workflows.starting.clear();
    await hub.close();await rm(dataDir,{recursive:true,force:true});
  });
  const base='http://127.0.0.1:'+await hub.listen();
  const token={'X-Hub-Token':hub.token};
  const {shutdownToken}=JSON.parse(await readFile(join(dataDir,'server.json'),'utf8'));
  const shutdown=(payload,address=base)=>fetch(address+'/api/internal/shutdown',{method:'POST',
    headers:{...token,'X-Shutdown-Token':shutdownToken,'Content-Type':'application/json'},
    body:JSON.stringify(payload)});
  await hub.mobileLink.update({enabled:true});
  const remote='http://127.0.0.1:'+hub.mobileServer.address().port;
  assert.equal((await shutdown({force:true},remote)).status,403);
  const events=await fetch(base+'/api/events',{headers:token,signal:AbortSignal.timeout(4000)});
  const stream=events.body.getReader();
  await stream.read();
  const started=once(hub.server,'request');
  const write=request(base+'/api/workbench/projects',{method:'POST',headers:{...token,'Content-Length':16}});
  write.on('error',()=>{});
  t.after(()=>write.destroy());
  write.flushHeaders();
  await started;
  assert.equal((await shutdown()).status,409);
  hub.runner.active.set('busy',{});
  hub.workflows.runs.set('busy',{});
  hub.workflows.starting.add('busy');
  t.mock.method(hub.desktopLink,'status',()=>({jobId:'desktop-job'}));
  t.mock.method(hub.profiles,'status',()=>({profiles:[{connection:{jobId:'profile-job'}}]}));
  for(const force of [false,'true',1,null])assert.equal((await shutdown({force})).status,409);
  assert.equal(shutdowns,0);
  assert.deepEqual(await (await shutdown({force:true})).json(),{ok:true});
  assert.equal(shutdowns,1);
  assert.equal(hub.runner.closing,true);
  assert.equal(hub.workflows.closing,true);
  assert.match(Buffer.from((await stream.read()).value).toString(),/event: runtime[\s\S]*"busyCount":5[\s\S]*"state":"restarting"/);
  await stream.cancel();
  write.destroy();
});

for(const outcome of [200,404,409,403,'timeout','unresponsive']){
  test(`forced stop validates identity and handles shutdown result ${outcome}`,async t=>{
    const data=await mkdtemp(join(tmpdir(),'starport-force-stop-'));
    t.after(()=>rm(data,{recursive:true,force:true}));
    const pid=process.pid,startedAt=Date.now();
    let running=true,signals=0,checks=0,port;
    const requests=[];
    port=await fixturePort(t,async(req,res)=>{
      if(req.url==='/')return res.end('<meta name="hub-token" content="fixture-token">');
      if(req.url==='/health'){
        checks++;
        return res.end(JSON.stringify({app:'harness-hub',root,pid,port,startedAt}));
      }
      assert.equal(req.url,'/api/internal/shutdown');
      const chunks=[];
      for await(const chunk of req)chunks.push(chunk);
      requests.push({headers:req.headers,body:JSON.parse(Buffer.concat(chunks))});
      if(outcome==='timeout')return;
      if(outcome===200)running=false;
      res.writeHead(outcome==='unresponsive'?200:outcome).end('{}');
    });
    await writeFile(join(data,'server.json'),JSON.stringify({root,pid,port,startedAt,shutdownToken:'secret'}));
    let lockChecks=0;
    const result=stopServer(pid,{data,root,port,forceShutdown:true,timeout:200,alive:()=>running,
      verifyLock:()=>{lockChecks++;},force:id=>{assert.equal(id,pid);signals++;running=false;}});
    if(outcome===403)await assert.rejects(result,/HTTP 403/);else await result;
    assert.equal(requests.length,1);
    assert.deepEqual(requests[0].body,{force:true});
    assert.equal(requests[0].headers['content-type'],'application/json');
    assert.equal(requests[0].headers['x-hub-token'],'fixture-token');
    assert.equal(requests[0].headers['x-shutdown-token'],'secret');
    assert.equal(signals,outcome===200||outcome===403?0:1);
    assert.equal(checks,1+signals);
    assert.equal(lockChecks,checks);
  });
}

for(const mode of ['graceful','legacy','404','timeout','busy','unauthorized']){
  test(`stopServer handles ${mode} without forcing an active or unauthorized server`,async t=>{
    const data=await mkdtemp(join(tmpdir(),'starport-stop-'));
    const pid=process.pid;
    const calls=[];
    let running=true;
    const server=createServer((req,res)=>{
      const path=req.url;
      if(path==='/')return res.end('<meta name="hub-token" content="fixture-token">');
      if(path==='/api/internal/shutdown'){
        calls.push({method:req.method,token:req.headers['x-hub-token'],shutdown:req.headers['x-shutdown-token']});
        if(mode==='timeout')return;
        res.statusCode={graceful:200,'404':404,busy:409,unauthorized:403}[mode];
        if(mode==='graceful')setTimeout(()=>{running=false;},15);
        return res.end(JSON.stringify(res.statusCode===200?{ok:true}:{error:'Rejected by server'}));
      }
      const payload={
        '/health':{app:'harness-hub',root,pid},
        '/api/state':{active:[]},
        '/api/workflows/state':{running:[]},
        '/api/collaboration/profiles':{profiles:[]}
      }[path];
      if(!payload){res.statusCode=404;return res.end('{}');}
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify(payload));
    });
    t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(data,{recursive:true,force:true});});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const port=server.address().port;
    await writeFile(join(data,'server.json'),JSON.stringify({root,pid,port,...mode==='legacy'?{}:{shutdownToken:'stop-secret'}}));
    const attempt=stopServer(pid,{root,data,port,timeout:300,alive:()=>running,force:async target=>{
      assert.equal(target,pid);calls.push('force');running=false;
    }});
    if(mode==='busy'||mode==='unauthorized')await assert.rejects(attempt,{status:mode==='busy'?409:403});
    else{await attempt;assert.equal(running,false);}
    const request={method:'POST',token:'fixture-token',shutdown:'stop-secret'};
    if(mode==='legacy')assert.deepEqual(calls,['force']);
    else if(['404','timeout'].includes(mode))assert.deepEqual(calls,[request,'force']);
    else assert.deepEqual(calls,[request]);
    if(['legacy','404','timeout'].includes(mode)){
      calls.length=0;
      running=true;
      await assert.rejects(stopServer(pid,{root,data,port,timeout:50,alive:()=>running,gracefulOnly:true,
        force:()=>{calls.push('force');}}),/无法完成星港优雅停服/);
      assert.equal(running,true);
      assert.deepEqual(calls,mode==='legacy'?[]:[request]);
    }
  });
}

for(const mode of ['legacy Edge','busy on recheck','new runtime','retry succeeds','identity changed','Edge disconnected']){
  test(`409 shutdown with Edge online: ${mode}`,async t=>{
    const data=await mkdtemp(join(tmpdir(),'starport-legacy-edge-'));
    t.after(()=>rm(data,{recursive:true,force:true}));
    const pid=process.pid,startedAt=Date.now();
    const configFile=join(data,'server.json');
    let port,running=true,shutdowns=0,edgeChecks=0,forces=0;
    const portReady=fixturePort(t,async(req,res)=>{
      const reply=(status,payload)=>res.writeHead(status).end(JSON.stringify(payload));
      if(req.url==='/')return res.end('<meta name="hub-token" content="fixture-token">');
      if(req.url==='/health')return reply(200,{app:'harness-hub',root,pid,port,startedAt});
      if(req.headers['x-hub-token']!=='fixture-token')return reply(401,{});
      switch(req.url){
        case '/api/internal/shutdown':
          if(req.method!=='POST'||req.headers['x-shutdown-token']!=='fixture')return reply(403,{});
          shutdowns++;
          if(shutdowns===2&&mode==='retry succeeds'){
            running=false;
            return reply(200,{ok:true});
          }
          return reply(409,{error:shutdowns===1?'Original conflict':'Second conflict'});
        case '/api/runtime/status':
          return mode==='new runtime'?reply(200,{pid,port,startedAt,busy:false,busyCount:0}):reply(404,{});
        case '/api/state':
          return reply(200,{active:mode==='busy on recheck'&&shutdowns===2?['new-task']:[]});
        case '/api/workflows/state':
          return reply(200,{running:[]});
        case '/api/collaboration/profiles':
          return reply(200,{profiles:[]});
        case '/api/edge/status':
          edgeChecks++;
          if(mode==='identity changed'&&edgeChecks===2){
            await writeFile(configFile,JSON.stringify({pid,port,root,startedAt,shutdownToken:'replacement'}));
          }
          return reply(200,{connected:!(mode==='Edge disconnected'&&edgeChecks===2)});
        default:
          return reply(404,{});
      }
    });
    port=await portReady;
    await writeFile(configFile,JSON.stringify({pid,port,root,startedAt,shutdownToken:'fixture'}));
    const result=stopServer(pid,{data,root,port,gracefulOnly:true,legacyRetryDelayMs:5,timeout:1000,
      alive:()=>running,force:async target=>{assert.equal(target,pid);forces++;running=false;}});
    if(['legacy Edge','retry succeeds'].includes(mode))await result;
    else if(mode==='identity changed')await assert.rejects(result,/Server identity mismatch/);
    else await assert.rejects(result,{status:409,message:'Original conflict'});
    assert.equal(shutdowns,mode==='new runtime'?1:2);
    assert.equal(edgeChecks,mode==='new runtime'?0:['busy on recheck','retry succeeds'].includes(mode)?1:2);
    assert.equal(forces,mode==='legacy Edge'?1:0);
    assert.equal(running,!['legacy Edge','retry succeeds'].includes(mode));
  });
}

test('the fresh server serves five All Hands seats and shuts down with a live Edge poll',async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),'starport-edge-shutdown-'));
  let close, allowClose;
  const closing=new Promise(resolve=>{allowClose=resolve;});
  const hub=createHub({dataDir,port:0,mobilePort:0,onShutdown:()=>close=closing.then(()=>hub.close())});
  t.after(async()=>{allowClose();await (close||hub.close());await rm(dataDir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+await hub.listen();
  const token={'X-Hub-Token':hub.token};
  const page=await fetch(base+'/');
  assert.equal(page.headers.get('cache-control'),'no-store');
  const html=await page.text();
  for(const name of ['i18n','mention-syntax','workflows','collab-ui']){
    const script=html.match(new RegExp(`src="(/${name}\\.js\\?v=[a-f0-9]{16})"`))?.[1];
    assert.ok(script,`${name} is versioned in the HTML`);
    const response=await fetch(base+script);
    assert.equal(response.status,200);
    await response.arrayBuffer();
  }
  for(const path of ['/api/collaborations','/api/workflows/state']){
    const response=await fetch(base+path,{headers:token});
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'no-store');
    const {collaborations}=await response.json();
    const hands=collaborations.find(template=>template.id==='builtin_all_hands');
    assert.equal(hands.name,'军师点头再动手');
    assert.deepEqual(hands.roles.map(({id,name})=>[id,name]),[
      ['commander','总指挥'],['scout','侦察与调研'],['designer','创作与设计'],['builder','核心执行'],['inspector','副脑 · 方案审计与漏洞排查']
    ]);
    const swarm=collaborations.find(template=>template.id==='builtin_swarm');
    assert.equal(swarm.name,'伙伴们！出动！');
  }
  const {shutdownToken}=JSON.parse(await readFile(join(dataDir,'server.json'),'utf8'));
  const shutdown=()=>fetch(base+'/api/internal/shutdown?source=test',{method:'POST',headers:{...token,'X-Shutdown-Token':shutdownToken}});
  assert.equal((await fetch(base+'/api/plugins/edge-bridge',{method:'PATCH',headers:token,body:JSON.stringify({enabled:true})})).status,200);
  const {code}=await (await fetch(base+'/api/edge/pair',{method:'POST',headers:token})).json();
  const extension={'X-Starport-Extension':'a'.repeat(32)};
  const {key}=await (await fetch(base+'/bridge/pair',{method:'POST',headers:extension,body:JSON.stringify({code})})).json();
  const poll=()=>fetch(base+'/bridge/poll?wait=1',{method:'POST',headers:{...extension,'X-Starport-Key':key},signal:AbortSignal.timeout(4000)});
  const started=once(hub.server,'request');
  const pendingPoll=poll();
  await started;
  const writeStarted=once(hub.server,'request');
  const write=request(base+'/api/workbench/projects',{method:'POST',headers:{...token,'Content-Length':16}});
  const written=once(write,'response');
  write.flushHeaders();
  await writeStarted;
  assert.equal((await shutdown()).status,409);
  write.end('{"name":"group"}');
  const [response]=await written;
  assert.equal(response.statusCode,201);
  response.resume();
  assert.equal((await shutdown()).status,200);
  assert.equal((await poll()).status,503);
  const duringShutdown=await fetch(base+'/api/runtime/restart',{method:'POST',headers:{...token,Origin:base}});
  assert.equal(duringShutdown.status,202);
  assert.equal((await duringShutdown.json()).mode,'restarting');
  allowClose();
  const result=await pendingPoll;
  assert.equal(result.status,200);
  assert.deepEqual(await result.json(),{commands:[]});
});

for(const scenario of ['idle','busy','explicit idle','local control']){
  test(`runtime API schedules safely for ${scenario} and publishes local SSE`,async t=>{
    const dataDir=await mkdtemp(join(tmpdir(),'starport-runtime-api-'));
    const scheduled=[];
    const hub=createHub({dataDir,port:0,mobilePort:0,hasCoreUpdate:()=>true,
      scheduleRestart:(...args)=>{scheduled.push(args);return 42;},
      mobileOptions:{scan:()=>({lan:[{name:'Fixture',ip:'192.168.1.10'}]}),probe:async()=>({})}});
    t.after(async()=>{await hub.close();await rm(dataDir,{recursive:true,force:true});});
    const port=await hub.listen(),base='http://127.0.0.1:'+port;
    const headers={'X-Hub-Token':hub.token,Origin:base};
    const get=(extra=headers,address=base)=>fetch(address+'/api/runtime/status',{headers:extra});
    const post=(extra=headers,address=base,mode)=>fetch(address+'/api/runtime/restart',{method:'POST',headers:extra,body:mode?JSON.stringify({mode}):undefined});
    assert.equal((await get({})).status,401);
    assert.equal((await post({Origin:base})).status,401);
    const cookie={Cookie:'hub='+hub.token,Origin:base};
    assert.equal((await get(cookie)).status,200);
    assert.equal((await post(cookie)).status,403);
    assert.equal((await post({'X-Hub-Token':hub.token})).status,403);
    assert.equal((await post({...headers,Origin:'https://example.invalid'})).status,403);
    assert.equal((await post(headers,base,'other')).status,400);
    if(scenario==='busy'){
      hub.runner.active.set('running',{});
      hub.workflows.runs.set('running',{});
      hub.workflows.starting.add('starting');
      t.mock.method(hub.desktopLink,'status',()=>({jobId:'desktop-job'}));
      t.mock.method(hub.profiles,'status',()=>({profiles:[{connection:{jobId:'profile-job'}}]}));
      t.after(()=>{hub.runner.active.clear();hub.workflows.runs.clear();hub.workflows.starting.clear();});
      await hub.mobileLink.update({enabled:true});
      const remote='http://127.0.0.1:'+hub.mobileServer.address().port;
      const remoteHeaders={...headers,Origin:remote};
      assert.equal((await get(remoteHeaders,remote)).status,403);
      assert.equal((await post(remoteHeaders,remote)).status,403);
      assert.equal((await fetch(remote+'/health',{headers:remoteHeaders})).status,403);
    }
    try{
      const status=await (await get()).json();
      assert.equal(status.port,port);
      assert.equal(status.updateAvailable,true);
      assert.equal(status.busyCount,scenario==='busy'?5:0);
      assert.deepEqual(status.restart,{scheduled:false,state:null,at:null,error:null});
      assert.equal(canRestart(await readHubSnapshot(base,root),root),scenario!=='busy');
      const events=await fetch(base+'/api/events',{headers,signal:AbortSignal.timeout(3000)});
      const stream=events.body.getReader();
      await stream.read();
      const expected=scenario==='idle'?'restarting':'waiting-for-idle';
      if(scenario==='local control')assert.equal((await hub.runner.localControl.reload()).scheduled,true);
      else{
        const result=await post(headers,base,scenario==='explicit idle'?'idle':undefined);
        assert.equal(result.status,202);
        const payload=await result.json();
        assert.equal(payload.mode,expected==='restarting'?'restarting':'scheduled');
        assert.equal(payload.restart.state,expected);
      }
      const event=Buffer.from((await stream.read()).value).toString();
      assert.match(event,/event: runtime/);
      assert.match(event,new RegExp(expected));
      await stream.cancel();
      assert.equal((await post()).status,202);
      assert.deepEqual(scheduled,[[root,dataDir,port,{immediate:scenario==='idle'}]]);
    }finally{
      hub.runner.active.clear();hub.workflows.runs.clear();hub.workflows.starting.clear();
    }
  });
}

for(const waiting of [false,true]){
  test(`force restart schedules and publishes without a state rollback (queued: ${waiting})`,async t=>{
    const dataDir=await mkdtemp(join(tmpdir(),'starport-force-api-'));
    const scheduled=[];
    const hub=createHub({dataDir,port:0,mobilePort:0,scheduleRestart:(...args)=>{scheduled.push(args);return 42;},
      mobileOptions:{scan:()=>({lan:[{name:'Fixture',ip:'192.168.1.10'}]}),probe:async()=>({})}});
    t.after(async()=>{hub.runner.active.clear();await hub.close();await rm(dataDir,{recursive:true,force:true});});
    const port=await hub.listen(),base='http://127.0.0.1:'+port;
    const headers={'X-Hub-Token':hub.token,Origin:base};
    const post=(extra=headers,address=base)=>fetch(address+'/api/runtime/restart',{method:'POST',headers:extra,body:'{"mode":"force"}'});
    const status=async()=>(await fetch(base+'/api/runtime/status',{headers})).json();
    hub.runner.active.set('busy',{});
    assert.equal((await post({Origin:base})).status,401);
    assert.equal((await post({'X-Hub-Token':hub.token})).status,403);
    await hub.mobileLink.update({enabled:true});
    const remote='http://127.0.0.1:'+hub.mobileServer.address().port;
    assert.equal((await post({...headers,Origin:remote},remote)).status,403);
    const lock={pid:process.pid,id:'watcher'};
    const update=(state,at=new Date().toISOString())=>writeFile(join(dataDir,'subagent-update.json'),JSON.stringify({
      pid:process.pid,port,state,at,watcherPid:lock.pid,lockId:lock.id
    }));
    await writeFile(join(dataDir,'idle-restart.lock'),JSON.stringify(lock));
    if(waiting)await update('waiting-for-idle');
    assert.equal((await status()).restart.state,waiting?'waiting-for-idle':null);
    const events=await fetch(base+'/api/events',{headers,signal:AbortSignal.timeout(4000)});
    const stream=events.body.getReader();
    await stream.read();
    const response=await post();
    assert.equal(response.status,202);
    const forced=await response.json();
    assert.equal(forced.busy,true);
    assert.equal(forced.mode,'restarting');
    assert.equal(forced.scheduled,true);
    assert.equal(forced.restart.state,'restarting');
    assert.match(Buffer.from((await stream.read()).value).toString(),/event: runtime[\s\S]*"state":"restarting"/);
    await stream.cancel();
    await update('waiting-for-idle',new Date(Date.parse(forced.restart.at)+1).toISOString());
    assert.deepEqual((await status()).restart,forced.restart);
    if(waiting){
      await update('restarting',new Date(Date.parse(forced.restart.at)-1).toISOString());
      assert.deepEqual((await status()).restart,forced.restart);
    }
    await update('restarting',new Date(Date.parse(forced.restart.at)+2).toISOString());
    assert.notEqual((await status()).restart.at,forced.restart.at);
    assert.equal((await post()).status,202);
    assert.deepEqual(scheduled,[[root,dataDir,port,{immediate:true,force:true}]]);
  });
}

test('restart status ignores stale server identities, timestamps and dead watcher locks',async t=>{
  const data=await mkdtemp(join(tmpdir(),'starport-status-'));
  t.after(()=>rm(data,{recursive:true,force:true}));
  const options={pid:10,port:8000,startedAt:Date.now()-1000,alive:pid=>pid===20};
  await writeFile(join(data,'idle-restart.lock'),JSON.stringify({pid:20,id:'owner'}));
  const status={pid:10,port:8000,watcherPid:20,lockId:'owner',state:'waiting-for-idle',at:new Date().toISOString()};
  const write=patch=>writeFile(join(data,'subagent-update.json'),JSON.stringify({...status,...patch}));
  await write({});
  assert.deepEqual(readRestartStatus(data,options),{scheduled:true,state:status.state,at:status.at,error:null});
  assert.equal(readRestartStatus(data,{...options,alive:()=>false}).scheduled,false);
  await write({at:new Date(Date.now()-100000).toISOString()});
  assert.equal(readRestartStatus(data,{...options,startedAt:0}).scheduled,false);
  for(const patch of [{pid:11},{port:8001},{lockId:'old owner'},{at:new Date(0).toISOString()},{at:'invalid'}]){
    await write(patch);
    assert.equal(readRestartStatus(data,options).scheduled,false);
  }
});

for(const firstConflict of [false,true]){
  test(`--immediate ${firstConflict?'waits after a 409':'stops once and launches without opening a window'}`,{timeout:18000},async t=>{
    const fixtureRoot=await mkdtemp(join(tmpdir(),'starport-watcher-'));
    const scripts=join(fixtureRoot,'scripts'),data=join(fixtureRoot,'data');
    for(const dir of [scripts,data,join(fixtureRoot,'public')])await mkdir(dir);
    await copyFile(new URL('../scripts/restart-when-idle.mjs',import.meta.url),join(scripts,'restart-when-idle.mjs'));
    await writeFile(join(scripts,'launch.mjs'),"import {writeFileSync} from 'node:fs';writeFileSync('launched',process.argv[2]);");
    const idleProcess=spawn(process.execPath,['-e','process.stdin.resume()'],{stdio:['pipe','ignore','ignore'],windowsHide:true});
    const exited=once(idleProcess,'exit');
    let stops=0,firstStopAt;
    const startedAt=Date.now();
    const server=createServer((req,res)=>{
      if(req.url==='/')return res.end('<meta name="hub-token" content="fixture-token">');
      const port=server.address().port;
      if(req.url==='/api/internal/shutdown'){
        stops++;
        firstStopAt??=Date.now();
        res.statusCode=firstConflict&&stops===1?409:200;
        res.end('{}');
        if(res.statusCode===200)idleProcess.stdin.end();
      }else if(req.url==='/api/runtime/status'){
        res.end(JSON.stringify({port,pid:idleProcess.pid,startedAt,busy:false,busyCount:0}));
      }else{
        res.end(JSON.stringify({app:'harness-hub',root:fixtureRoot,port,pid:idleProcess.pid,startedAt}));
      }
    });
    t.after(async()=>{
      idleProcess.stdin.end();
      await exited;
      server.closeAllConnections();
      await new Promise(resolve=>server.close(resolve));
      await rm(fixtureRoot,{recursive:true,force:true,maxRetries:5,retryDelay:100});
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const port=server.address().port,pid=idleProcess.pid;
    await writeFile(join(data,'server.json'),JSON.stringify({root:fixtureRoot,pid,port,startedAt,shutdownToken:'fixture'}));
    const start=Date.now();
    assert.ok(scheduleIdleRestart(fixtureRoot,data,port,{immediate:true}));
    const until=async(predicate,timeout)=>{
      const end=Date.now()+timeout;
      while(!await predicate()){
        if(Date.now()>end)throw new Error('Watcher timed out');
        await delay(50);
      }
    };
    if(firstConflict)await until(()=>stops===1&&readRestartStatus(data,{pid,port,startedAt}).state==='waiting-for-idle',5000);
    await until(async()=>{
      const state=await readFile(join(data,'subagent-update.json'),'utf8').then(JSON.parse,()=>null);
      const locked=await readFile(join(data,'idle-restart.lock'),'utf8').then(()=>true,()=>false);
      return state?.state==='updated'&&!locked;
    },14000);
    assert.ok(firstStopAt-start>=180&&firstStopAt-start<5000);
    assert.equal(stops,firstConflict?2:1);
    assert.equal(await readFile(join(fixtureRoot,'launched'),'utf8'),'--no-open');
  });
}

async function cliFixture(t){
  const fixtureRoot=await mkdtemp(join(tmpdir(),'starport-watcher-cli-'));
  t.after(()=>rm(fixtureRoot,{recursive:true,force:true}));
  const scripts=join(fixtureRoot,'scripts'),data=join(fixtureRoot,'data');
  for(const dir of [scripts,data,join(fixtureRoot,'public')])await mkdir(dir);
  const watcher=join(scripts,'restart-when-idle.mjs');
  const launchMarker=join(fixtureRoot,'launched');
  await copyFile(new URL('../scripts/restart-when-idle.mjs',import.meta.url),watcher);
  await writeFile(join(scripts,'launch.mjs'),`import {writeFileSync} from 'node:fs';
    writeFileSync('launched',JSON.stringify({args:process.argv.slice(2),port:process.env.HARNESS_HUB_PORT}));`);
  async function run(port,...args){
    const child=spawn(process.execPath,[watcher,...args],{
      cwd:fixtureRoot,env:{...process.env,HARNESS_HUB_PORT:String(port),HARNESS_HUB_DATA:data},
      windowsHide:true,stdio:['ignore','pipe','pipe']
    });
    let stdout='',stderr='';
    child.stdout.setEncoding('utf8').on('data',chunk=>{stdout+=chunk;});
    child.stderr.setEncoding('utf8').on('data',chunk=>{stderr+=chunk;});
    const [code]=await once(child,'close');
    return {code,stdout,stderr};
  }
  return {fixtureRoot,data,launchMarker,watcher,run};
}

async function fixturePort(t,handler){
  const server=createServer(handler);
  if(t)t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=server.address().port;
  if(!t)await new Promise(resolve=>server.close(resolve));
  return port;
}

test('--launch-if-stopped starts on the fallback port with no server.json',async t=>{
  const {data,launchMarker,run}=await cliFixture(t);
  const port=await fixturePort();
  const result=await run(port,'--immediate','--launch-if-stopped');
  assert.equal(result.code,0,result.stderr);
  assert.match(result.stdout,/Starport started/);
  assert.deepEqual(JSON.parse(await readFile(launchMarker,'utf8')),{args:['--no-open'],port:String(port)});
  await assert.rejects(readFile(join(data,'subagent-update.json')),{code:'ENOENT'});
});

for(const service of ['another program','another Starport root']){
  test(`--launch-if-stopped rejects a port occupied by ${service}`,async t=>{
    const {data,launchMarker,fixtureRoot,run}=await cliFixture(t);
    const port=await fixturePort(t,(_req,res)=>{
      if(service==='another program')res.writeHead(404).end('not found');
      else res.end(JSON.stringify({app:'harness-hub',root:join(fixtureRoot,'another-root')}));
    });
    await writeFile(join(data,'server.json'),JSON.stringify({root:fixtureRoot,pid:process.pid,port}));
    const result=await run(await fixturePort(),'--launch-if-stopped');
    assert.equal(result.code,1);
    assert.match(result.stderr,new RegExp(`Port ${port} is occupied`));
    await assert.rejects(readFile(launchMarker),{code:'ENOENT'});
  });
}

test('explicit modes refuse to act while the recorded PID survives an unreachable health check',async t=>{
  const {data,launchMarker,fixtureRoot,run}=await cliFixture(t);
  const port=await fixturePort();
  await writeFile(join(data,'server.json'),JSON.stringify({root:fixtureRoot,pid:process.pid,port}));
  for(const mode of ['--launch-if-stopped','--stop-only']){
    const result=await run(port,mode);
    assert.equal(result.code,1);
    assert.match(result.stderr,/still running but \/health is unreachable/);
  }
  await assert.rejects(readFile(launchMarker),{code:'ENOENT'});
});

test('--stop-only succeeds without launching if the service is already stopped',async t=>{
  const {launchMarker,run}=await cliFixture(t);
  const result=await run(await fixturePort(),'--stop-only');
  assert.equal(result.code,0,result.stderr);
  assert.match(result.stdout,/already stopped/);
  await assert.rejects(readFile(launchMarker),{code:'ENOENT'});
});

test('--stop-only fails on a live restart lock before inspecting server.json',async t=>{
  const {data,launchMarker,run}=await cliFixture(t);
  await writeFile(join(data,'idle-restart.lock'),JSON.stringify({pid:process.pid,id:'live'}));
  const result=await run(await fixturePort(),'--stop-only');
  assert.equal(result.code,1);
  assert.match(result.stderr,/already in progress.*idle-restart\.lock/);
  await assert.rejects(readFile(launchMarker),{code:'ENOENT'});
});

test('--launch-if-stopped reports a pending operation on a live restart lock',async t=>{
  const {data,launchMarker,run}=await cliFixture(t);
  const lock=join(data,'idle-restart.lock');
  const owner=JSON.stringify({pid:process.pid,id:'live'});
  await writeFile(lock,owner);
  const result=await run(await fixturePort(),'--immediate','--launch-if-stopped');
  assert.equal(result.code,2);
  assert.match(result.stdout,/already handling a restart or shutdown request/);
  assert.equal(result.stderr,'');
  assert.equal(await readFile(lock,'utf8'),owner);
  await assert.rejects(readFile(launchMarker),{code:'ENOENT'});
});

test('--launch-if-stopped supersedes a verified legacy watcher process',async t=>{
  const {data,launchMarker,run}=await cliFixture(t);
  const watcher=spawn(process.execPath,['-e','process.stdin.resume()'],{stdio:['pipe','ignore','ignore'],windowsHide:true});
  const exited=once(watcher,'exit');
  t.after(async()=>{watcher.stdin.end();await exited;});
  const id='legacy-watcher',lock=join(data,'idle-restart.lock');
  await writeFile(lock,JSON.stringify({pid:watcher.pid,id}));
  await writeFile(join(data,'subagent-update.json'),JSON.stringify({
    pid:process.pid,watcherPid:watcher.pid,lockId:id,state:'waiting-for-idle'
  }));
  const result=await run(await fixturePort(),'--immediate','--launch-if-stopped');
  assert.equal(result.code,0,result.stderr);
  assert.match(result.stdout,/Replaced outdated Starport restart watcher/);
  await exited;
  await readFile(launchMarker,'utf8');
  await assert.rejects(readFile(lock),{code:'ENOENT'});
});

test('--force replaces the waiting monitor, aborts a task and brings up a new service', {timeout:18000},async t=>{
  const {fixtureRoot,data,launchMarker,watcher,run}=await cliFixture(t);
  const service=join(fixtureRoot,'service.mjs'),lock=join(data,'idle-restart.lock');
  const aborted=join(fixtureRoot,'aborted');
  await writeFile(join(fixtureRoot,'public','index.html'),'<meta name="hub-token" content="__HUB_TOKEN__">');
  await writeFile(service,`
    import {writeFileSync} from 'node:fs';
    import {createHub} from ${JSON.stringify(new URL('../src/server.mjs',import.meta.url).href)};
    const hub=createHub({root:process.cwd(),port:Number(process.env.HARNESS_HUB_PORT),mobilePort:0,hasCoreUpdate:()=>false,
      onShutdown:async()=>{await hub.close();process.exit(0);}});
    if(process.argv.includes('--busy')){
      const controller=new AbortController();
      const done=new Promise(resolve=>controller.signal.addEventListener('abort',()=>{
        writeFileSync('aborted',String(process.pid));resolve();
      },{once:true}));
      hub.runner.active.set('test-task',{controller,done});
    }
    await hub.listen();
  `);
  await writeFile(join(fixtureRoot,'scripts','launch.mjs'),`
    import {spawn} from 'node:child_process';
    import {writeFileSync} from 'node:fs';
    const child=spawn(process.execPath,[${JSON.stringify(service)}],{detached:true,windowsHide:true,stdio:'ignore'});
    await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
    writeFileSync('launched',String(child.pid));
    child.unref();
  `);
  const port=await fixturePort(),base='http://127.0.0.1:'+port;
  const env={...process.env,HARNESS_HUB_PORT:String(port),HARNESS_HUB_DATA:data};
  const spawnChild=(path,args=[])=>spawn(process.execPath,[path,...args],{cwd:fixtureRoot,env,windowsHide:true,stdio:'ignore'});
  const first=spawnChild(service,['--busy']);
  let waiting;
  const until=async predicate=>{
    const deadline=Date.now()+6000;
    do {
      const value=await predicate().catch(()=>null);
      if(value)return value;
      await delay(50);
    }while(Date.now()<deadline);
    throw new Error('Isolated Starport did not reach the expected state');
  };
  const readConfig=()=>readFile(join(data,'server.json'),'utf8').then(JSON.parse);
  try{
    const config=await until(readConfig);
    waiting=spawnChild(watcher);
    const oldWaiting=once(waiting,'exit');
    const oldExited=once(first,'exit');
    await until(async()=>readRestartStatus(data,config).state==='waiting-for-idle');
    const ownership=JSON.parse(await readFile(lock,'utf8'));
    assert.equal(ownership.pid,waiting.pid);
    assert.equal((await readHubSnapshot(base,fixtureRoot)).runtime.busy,true);
    const forced=await run(port,'--force');
    assert.equal(forced.code,0,forced.stderr);
    await oldWaiting;
    assert.equal((await oldExited)[0],0);
    assert.equal(await readFile(aborted,'utf8'),String(first.pid));
    const replacement=await until(async()=>{
      const snapshot=await readHubSnapshot(base,fixtureRoot);
      return snapshot.health.pid!==first.pid&&snapshot;
    });
    assert.equal(replacement.runtime.busy,false);
    assert.equal(replacement.health.pid,Number(await readFile(launchMarker,'utf8')));
    assert.equal(JSON.parse(await readFile(join(data,'subagent-update.json'),'utf8')).state,'updated');
    await assert.rejects(readFile(lock),{code:'ENOENT'});
    const stopped=await run(port,'--force','--stop-only');
    assert.equal(stopped.code,0,stopped.stderr);
    assert.equal(JSON.parse(await readFile(join(data,'subagent-update.json'),'utf8')).state,'stopped');
    await assert.rejects(readFile(lock),{code:'ENOENT'});
  }finally{
    for(const child of [waiting,first])if(child&&child.exitCode===null&&child.signalCode===null)child.kill();
    const launched=Number(await readFile(launchMarker,'utf8').catch(()=>0));
    const config=await readConfig().catch(()=>null);
    if(launched>0&&launched!==first.pid&&config?.pid===launched){
      const health=await fetch(base+'/health',{signal:AbortSignal.timeout(500)}).then(res=>res.json()).catch(()=>null);
      if(health?.pid===launched&&health.startedAt===config.startedAt)process.kill(launched,'SIGTERM');
    }
  }
});

test('a watcher that loses the lock before shutdown leaves the service and new owner alone',async t=>{
  const {fixtureRoot,data,launchMarker,run}=await cliFixture(t);
  const lock=join(data,'idle-restart.lock'),replacement={id:'new-owner',pid:process.pid};
  const startedAt=Date.now(),pid=process.pid;
  let port,shutdowns=0;
  port=await fixturePort(t,async(req,res)=>{
    if(req.url==='/')return res.end('<meta name="hub-token" content="fixture-token">');
    if(req.url==='/api/internal/shutdown'){shutdowns++;return res.end('{}');}
    if(req.url==='/api/runtime/status'){
      // Change ownership while the waiter's idle check is in flight.
      await writeFile(lock,JSON.stringify(replacement));
      return res.end(JSON.stringify({pid,port,startedAt,busy:false,busyCount:0}));
    }
    res.end(JSON.stringify({app:'harness-hub',root:fixtureRoot,pid,port,startedAt}));
  });
  await writeFile(join(data,'server.json'),JSON.stringify({pid,port,root:fixtureRoot,startedAt,shutdownToken:'fixture'}));
  const result=await run(port,'--launch-if-stopped','--max-wait-minutes','0.04');
  assert.equal(result.code,2,result.stderr);
  assert.match(result.stdout,/lock ownership changed/);
  assert.equal(shutdowns,0);
  assert.deepEqual(JSON.parse(await readFile(lock,'utf8')),replacement);
  await assert.rejects(readFile(launchMarker),{code:'ENOENT'});
});

for(const scenario of ['idle','busy','shutdown conflict']){
  test(`--stop-only handles a running service with ${scenario}`,{timeout:10000},async t=>{
    const {fixtureRoot,data,launchMarker,run}=await cliFixture(t);
    const child=spawn(process.execPath,['-e','process.stdin.resume()'],{stdio:['pipe','ignore','ignore'],windowsHide:true});
    const exited=once(child,'exit');
    t.after(async()=>{child.stdin.end();await exited;});
    const startedAt=Date.now(),pid=child.pid,busy=scenario==='busy';
    let stops=0,port;
    port=await fixturePort(t,(req,res)=>{
      if(req.url==='/')return res.end('<meta name="hub-token" content="fixture-token">');
      if(req.url==='/api/internal/shutdown'){
        stops++;
        res.writeHead(scenario==='shutdown conflict'?409:200).end('{}');
        if(res.statusCode===200)child.stdin.end();
        return;
      }
      const identity={port,pid,startedAt};
      res.end(JSON.stringify(req.url==='/health'?{...identity,app:'harness-hub',root:fixtureRoot}:
        {...identity,busy,busyCount:Number(busy)}));
    });
    await writeFile(join(data,'server.json'),JSON.stringify({root:fixtureRoot,pid,port,startedAt,shutdownToken:'fixture'}));
    const result=await run(port,'--immediate','--stop-only','--max-wait-minutes','0.04');
    if(scenario==='idle'){
      assert.equal(result.code,0,result.stderr);
      assert.match(result.stdout,/stopped gracefully/);
      assert.equal(stops,1);
      assert.equal(JSON.parse(await readFile(join(data,'subagent-update.json'),'utf8')).state,'stopped');
      await exited;
    }else{
      assert.equal(result.code,1,result.stderr);
      assert.match(result.stdout,/Waiting for all Starport tasks/);
      assert.match(result.stderr,/Timed out waiting/);
      assert.equal(stops,busy?0:1);
      assert.equal(child.exitCode,null);
    }
    await assert.rejects(readFile(launchMarker),{code:'ENOENT'});
  });
}

test('Windows restart and purge use the graceful watcher and gate cleanup on its exit code',async()=>{
  for(const [script,mode] of [['restart-hub.ps1','launch-if-stopped'],['purge-hub.ps1','stop-only']]){
    const source=await readFile(new URL('../scripts/'+script,import.meta.url),'utf8');
    assert.match(source,new RegExp(`restart-when-idle\\.mjs[^\\r\\n]+--immediate[^\\r\\n]+--${mode}`));
    assert.doesNotMatch(source,/Stop-Process|hub-running\.mjs/i);
    if(mode==='stop-only')assert.match(source,/if \(\$exitCode -ne 0\) \{[\s\S]*?exit \$exitCode[\s\S]*?purge-db\.mjs/);
  }
});
