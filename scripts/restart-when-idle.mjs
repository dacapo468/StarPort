import { readFile, writeFile, open, unlink, rename, stat, mkdir } from 'node:fs/promises';
import { existsSync, openSync, closeSync, readFileSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from 'node:net';

const currentScriptMtimeMs=Math.trunc(statSync(fileURLToPath(import.meta.url)).mtimeMs);

// A one-shot local updater for a server that cannot reload adapters mid-run.
// The default mode waits for idle. Both modes require a matching server identity.
export function canRestart(snapshot,expectedRoot){
  const health=snapshot?.health;
  if(health?.app!=='harness-hub'||typeof health.root!=='string'||resolve(health.root)!==resolve(expectedRoot))return false;
  if(snapshot.runtime)return snapshot.runtime.busy===false&&snapshot.runtime.busyCount===0&&
    snapshot.runtime.pid===health.pid&&snapshot.runtime.startedAt===health.startedAt&&snapshot.runtime.port===health.port;
  const workflowsIdle=snapshot?.workflows==null||Array.isArray(snapshot.workflows.running)&&snapshot.workflows.running.length===0;
  const profilesIdle=snapshot?.profiles==null||Array.isArray(snapshot.profiles.profiles)&&!snapshot.profiles.profiles.some(profile=>profile.connection?.jobId);
  return Array.isArray(snapshot.state?.active)&&snapshot.state.active.length===0&&!snapshot.state.collaboration?.jobId&&workflowsIdle&&profilesIdle;
}

function requestTimeout(ms,signal){
  const timeout=AbortSignal.timeout(ms);
  return signal?AbortSignal.any([timeout,signal]):timeout;
}

async function hubToken(base,signal){
  const response=await fetch(base+'/',{redirect:'error',signal:requestTimeout(3000,signal)});
  if(!response.ok)throw new Error('Cannot read server token');
  const html=await response.text();
  const token=html.match(/name="hub-token" content="([^"]+)"/)?.[1];
  if(!token)throw new Error('Missing server token');
  return token;
}

// A server from before the workflow engine answers 404 for its state; it has no workflow runs.
export async function readHubSnapshot(base,root,{signal}={}){
  const responseHealth=await fetch(base+'/health',{redirect:'error',signal:requestTimeout(3000,signal)});
  if(!responseHealth.ok)throw new Error('Cannot confirm server identity');
  const health=await responseHealth.json();
  if(health.app!=='harness-hub'||resolve(health.root)!==resolve(root))throw new Error('Server identity mismatch');
  const headers={'X-Hub-Token':await hubToken(base,signal)};
  const runtime=await fetch(base+'/api/runtime/status',{headers,redirect:'error',signal:requestTimeout(5000,signal)});
  if(runtime.ok)return {health,runtime:await runtime.json()||{}};
  if(runtime.status!==404)throw new Error('Cannot confirm runtime activity');
  const response=await fetch(base+'/api/state',{headers,redirect:'error',signal:requestTimeout(5000,signal)});
  if(!response.ok)throw new Error('Cannot confirm idle state');
  const flows=await fetch(base+'/api/workflows/state',{headers,redirect:'error',signal:requestTimeout(5000,signal)});
  if(!flows.ok&&flows.status!==404)throw new Error('Cannot confirm idle state');
  const profiles=await fetch(base+'/api/collaboration/profiles',{headers,redirect:'error',signal:requestTimeout(5000,signal)});
  if(!profiles.ok&&profiles.status!==404)throw new Error('Cannot confirm account worker state');
  return {health,state:await response.json(),workflows:flows.ok?await flows.json():null,profiles:profiles.ok?await profiles.json():null};
}
function processAlive(pid){
  try{process.kill(pid,0);return true;}catch(error){if(error.code==='ESRCH')return false;if(error.code==='EPERM')return true;throw error;}
}

function terminate(pid){
  process.kill(pid,'SIGTERM');
}

export async function stopServer(pid,{data,root,port,alive=processAlive,force=terminate,timeout=12000,
  gracefulOnly=false,forceShutdown=false,legacyRetryDelayMs=1500,verifyLock=()=>{}}){
  if(!Number.isSafeInteger(pid)||pid<=0||!Number.isInteger(port)||port<=0||port>65535)throw new Error('Invalid server PID or port');
  const file=join(data,'server.json'),base=`http://127.0.0.1:${port}`;
  async function identity(){
    const config=JSON.parse(await readFile(file,'utf8'));
    if(config?.pid!==pid||(config.port??port)!==port||typeof config.root!=='string'||resolve(config.root)!==resolve(root))
      throw new Error('Server identity mismatch');
    return config;
  }
  const config=await identity();
  function checkHealth(health,strict=false){
    if(health?.app!=='harness-hub'||typeof health.root!=='string'||resolve(health.root)!==resolve(root)||
      (health.pid!==undefined&&health.pid!==pid)||(config.startedAt!==undefined&&health.startedAt!==config.startedAt)||
      (strict&&(health.pid!==pid||health.port!==port||config.port!==port||!Number.isFinite(config.startedAt)))){
      throw new Error('Server identity mismatch');
    }
  }
  async function recheckIdentity(){
    const current=await identity().catch(()=>{throw new Error('Server identity mismatch');});
    if(current.port!==config.port||current.startedAt!==config.startedAt||current.shutdownToken!==config.shutdownToken)
      throw new Error('Server identity mismatch');
  }
  async function waitForExit(){
    const deadline=Date.now()+timeout;
    while(alive(pid)&&Date.now()<deadline)await delay(Math.min(100,Math.max(0,deadline-Date.now())));
    return !alive(pid);
  }
  async function forceAndWait(){
    try{await force(pid);}catch(error){if(alive(pid))throw error;}
    if(!await waitForExit())throw new Error(`Server process ${pid} did not exit`);
  }
  if(!alive(pid))return;
  if(forceShutdown){
    async function verifyServer(){
      const health=await fetch(base+'/health',{redirect:'error',signal:AbortSignal.timeout(3000)});
      if(!health.ok)throw new Error('Cannot confirm server identity');
      checkHealth(await health.json(),true);
      await recheckIdentity();
      await verifyLock();
    }
    const token=config.shutdownToken?await hubToken(base):null;
    await verifyServer();
    if(token){
      let response;
      try{
        response=await fetch(base+'/api/internal/shutdown',{method:'POST',redirect:'error',
          headers:{'X-Hub-Token':token,'X-Shutdown-Token':config.shutdownToken,'Content-Type':'application/json'},
          body:JSON.stringify({force:true}),signal:AbortSignal.timeout(Math.min(timeout,3000))});
      }catch(error){
        if(!alive(pid))return;
        if(error.name!=='TimeoutError')throw error;
      }
      if(response){
        await response.body?.cancel().catch(()=>{});
        if(response.status===200){
          if(await waitForExit())return;
        }else if(![404,409].includes(response.status)){
          throw new Error(`Shutdown request failed (HTTP ${response.status})`);
        }
      }
    }
    if(!alive(pid))return;
    try{await verifyServer();}catch(error){if(!alive(pid))return;throw error;}
    if(alive(pid))await forceAndWait();
    return;
  }
  if(config.shutdownToken){
    const token=await hubToken(base);
    const health=await fetch(base+'/health',{redirect:'error',signal:AbortSignal.timeout(3000)});
    if(!health.ok)throw new Error('Cannot confirm server identity');
    checkHealth(await health.json());
    const shutdown=()=>fetch(base+'/api/internal/shutdown',{method:'POST',redirect:'error',
      headers:{'X-Hub-Token':token,'X-Shutdown-Token':config.shutdownToken},signal:AbortSignal.timeout(Math.min(timeout,3000))});
    await recheckIdentity();
    await verifyLock();
    let response;
    try{
      response=await shutdown();
    }catch(error){
      if(error.name!=='TimeoutError')throw error;
      if(gracefulOnly&&await waitForExit())return;
    }
    if(response?.ok){
      await response.json();
      if(await waitForExit())return;
    }else if(response&&response.status!==404){
      const result=await response.json().catch(()=>null);
      const conflict=Object.assign(new Error(result?.error||`Shutdown request failed (HTTP ${response.status})`),{status:response.status});
      if(response.status!==409)throw conflict;
      async function confirmLegacyIdle(){
        const snapshot=await readHubSnapshot(base,root).catch(()=>{throw conflict;});
        if(snapshot.runtime!=null)throw conflict;
        if(!canRestart(snapshot,root))throw conflict;
        const edge=await fetch(base+'/api/edge/status',{headers:{'X-Hub-Token':token},redirect:'error',
          signal:AbortSignal.timeout(3000)}).catch(()=>null);
        if(edge?.status!==200||(await edge.json().catch(()=>null))?.connected!==true)throw conflict;
        checkHealth(snapshot.health,true);
        await recheckIdentity();
        await verifyLock();
        if(!alive(pid))throw conflict;
      }
      // The pre-runtime API server counts Edge long polls as writes. Give short writes time to finish.
      await confirmLegacyIdle();
      await delay(legacyRetryDelayMs);
      await recheckIdentity();
      await verifyLock();
      if(!alive(pid))throw conflict;
      const retry=await shutdown().catch(()=>{throw conflict;});
      if(retry.status===200){
        await retry.json();
        if(await waitForExit())return;
        throw new Error(`Server process ${pid} did not exit`);
      }
      await retry.body?.cancel();
      if(retry.status!==409)throw conflict;
      await confirmLegacyIdle();
      await forceAndWait();
      return 'legacy-edge';
    }else if(response)await response.body?.cancel();
  }
  // Recheck the identity and activity before falling back to an OS signal.
  if(!alive(pid))return;
  if(gracefulOnly)throw new Error('无法完成星港优雅停服');
  const snapshot=await readHubSnapshot(base,root);
  checkHealth(snapshot.health);
  await recheckIdentity();
  if(!canRestart(snapshot,root))throw Object.assign(new Error('Starport is still busy'),{status:409});
  if(snapshot.runtime!=null)throw new Error('无法完成星港优雅停服');
  await verifyLock();
  if(alive(pid))await forceAndWait();
}
export async function waitForIdle(readSnapshot,{root,wait,checks=3,maxChecks=43200}={}){
  let idle=0;
  for(let count=0;count<maxChecks;count++){
    let snapshot;try{snapshot=await readSnapshot();}catch(error){if(error.changed||error.lockLost)throw error;idle=0;await wait();continue;}
    if(canRestart(snapshot,root)){if(++idle>=checks)return snapshot;}else idle=0;
    await wait();
  }
  throw new Error('Idle restart expired without stopping any process');
}
// A single watcher per data directory. Verify the previous owner's identity before taking over.
export async function acquireRestartLock(data,{alive=processAlive,force=terminate,supersedeOutdated=false,supersedeWaiting=false,
  scriptMtimeMs=currentScriptMtimeMs,lockName='idle-restart.lock'}={}){
  const file=join(data,lockName),owner={pid:process.pid,id:randomUUID(),scriptMtimeMs};
  const readJson=async name=>JSON.parse(await readFile(join(data,name),'utf8'));
  const ownsLock=async lock=>{
    const current=await readJson(lockName).catch(()=>null);
    return current!==null&&current.id===lock.id&&current.pid===lock.pid;
  };
  const verifyLock=async()=>{
    if(!await ownsLock(owner))throw Object.assign(new Error('Starport restart lock ownership changed'),{lockLost:true});
  };
  async function supersede(lock){
    if(!(supersedeWaiting||supersedeOutdated&&lock.scriptMtimeMs!==scriptMtimeMs)||lock.pid===owner.pid||
      typeof lock.id!=='string'||!lock.id)return false;
    const attempts=supersedeWaiting?13:4;
    for(let attempt=0;attempt<attempts;attempt++){
      if(!await ownsLock(lock))return false;
      if(!alive(lock.pid))return true;
      const config=await readJson('server.json').catch(error=>error.code==='ENOENT'?{}:null);
      if(!config||config.pid===lock.pid)return false;
      const status=await readJson('subagent-update.json').catch(()=>null);
      const verified=status?.watcherPid===lock.pid&&status.lockId===lock.id&&Number.isSafeInteger(status.pid)&&status.pid>0&&status.pid!==lock.pid;
      if(verified&&status.state==='waiting-for-idle'){
        if(!await ownsLock(lock))return false;
        try{await force(lock.pid);}catch(error){if(alive(lock.pid))throw error;}
        const deadline=performance.now()+3000;
        while(alive(lock.pid)&&performance.now()<deadline)await delay(50);
        return !alive(lock.pid);
      }
      if(attempt===attempts-1||(!supersedeWaiting&&(!verified||status.state!=='restarting')))return false;
      await delay(250);
    }
    return false;
  }
  let supersededPid;
  for(let attempt=0;attempt<4;attempt++){
    let handle;
    try{handle=await open(file,'wx');await handle.writeFile(JSON.stringify(owner));await handle.close();
      const release=async()=>{if(await ownsLock(owner))await unlink(file).catch(()=>{});};
      return Object.assign(release,{id:owner.id,verifyLock,supersededPid});
    }catch(error){await handle?.close().catch(()=>{});if(error.code!=='EEXIST')throw error;
      // A fresh empty lock may belong to a watcher that has not finished writing yet; a stale one was interrupted mid-start.
      let current;
      const attempts=supersedeWaiting?13:1;
      for(let readAttempt=0;readAttempt<attempts;readAttempt++){
        current=await readJson(lockName).catch(()=>undefined);
        if(current!==undefined||readAttempt===attempts-1)break;
        if(!await stat(file).catch(()=>null))break;
        await delay(250);
      }
      if(current===undefined){
        const info = await stat(file).catch(() => null);
        if(!info&&supersedeWaiting)continue;
        if(!info||Date.now()-info.mtimeMs<5000)return null;
        await unlink(file).catch(() => {});
        continue;
      }
      if(!current||typeof current!=='object')return null;
      if(Number.isSafeInteger(current.pid)&&current.pid>0&&alive(current.pid)){
        if(!await supersede(current)){
          if(!await ownsLock(current))continue;
          return null;
        }
        supersededPid=current.pid;
      }
      if(!await ownsLock(current))continue;
      await unlink(file).catch(() => {});
    }
  }
  return null;
}

async function writeStatus(file,value){
  const temp=file+'.'+process.pid+'.tmp';
  try{
    await writeFile(temp,JSON.stringify(value));
    for(let attempt=0;;attempt++){
      try{await rename(temp,file);return;}
      catch(error){
        if(attempt===4||!['EPERM','EBUSY','EACCES'].includes(error.code))throw error;
        await delay(40*(attempt+1));
      }
    }
  }finally{await unlink(temp).catch(()=>{});}
}
export function readRestartStatus(data,{pid,port,startedAt=0,alive=processAlive}){
  const idle={scheduled:false,state:null,at:null,error:null};
  const read=name=>{try{return JSON.parse(readFileSync(join(data,name),'utf8'));}catch{return null;}};
  const status=read('subagent-update.json'),lock=read('idle-restart.lock');
  const at=Date.parse(status?.at);
  if(status?.pid!==pid||status?.port!==port||!Number.isFinite(at)||at<startedAt||at>Date.now()+1000)return idle;
  if(status.state==='error'&&Date.now()-at<60000&&(!lock||lock.pid===status.watcherPid))
    return {...idle,state:'error',at:status.at,error:status.error??null};
  if(!['waiting-for-idle','restarting'].includes(status.state)||!lock||lock.pid!==status.watcherPid||
    Date.now()-at>90000||(status.lockId&&lock.id!==status.lockId)||
    !Number.isSafeInteger(lock.pid)||lock.pid<=0||!alive(lock.pid))return idle;
  return {scheduled:true,state:status.state,at:status.at,error:null};
}

export function scheduleIdleRestart(root,data,port,{immediate=false,force=false}={}){
  const output=openSync(join(data,'idle-restart.log'),'a');
  try{const child=spawn(process.execPath,[join(root,'scripts','restart-when-idle.mjs'),...force?['--force']:immediate?['--immediate']:[]],{cwd:root,env:{...process.env,HARNESS_HUB_PORT:String(port),HARNESS_HUB_DATA:data},detached:true,windowsHide:true,stdio:['ignore',output,output]});child.on('error',()=>{});child.unref();return child.pid;}
  finally{closeSync(output);}
}
// Failed HTTP is not proof of an unused port. Check for non-HTTP listeners too.
async function probeServer(base,port,root){
  const response=await fetch(base+'/health',{redirect:'error',signal:AbortSignal.timeout(3000)}).catch(()=>null);
  const health=response?.ok?await response.json().catch(()=>null):null;
  if(health?.app==='harness-hub'&&typeof health.root==='string'&&resolve(health.root)===root)return health;
  const occupied=response!==null||await new Promise((resolve,reject)=>{
    const socket=connect({host:'127.0.0.1',port});
    socket.setTimeout(1000,()=>socket.destroy(new Error(`Cannot verify whether port ${port} is free`)));
    socket.once('connect',()=>{socket.destroy();resolve(true);});
    socket.once('error',error=>{if(error.code==='ECONNREFUSED')resolve(false);else reject(error);});
  });
  if(occupied)throw new Error(`Port ${port} is occupied by a different Starport root or another program`);
  return null;
}

async function main(){
  const args=process.argv.slice(2),forceShutdown=args.includes('--force');
  const launchIfStopped=args.includes('--launch-if-stopped'),stopOnly=args.includes('--stop-only');
  if(stopOnly&&launchIfStopped)throw new Error('Choose either --stop-only or --launch-if-stopped');
  const explicit=launchIfStopped||stopOnly;
  const log=message=>{if(explicit)console.log(message);};
  const maxWaitArg=args.indexOf('--max-wait-minutes');
  const waitMs=maxWaitArg<0?null:Number(args[maxWaitArg+1])*60_000;
  if(waitMs!==null&&(!Number.isFinite(waitMs)||waitMs<=0))throw new Error('--max-wait-minutes requires a positive number');
  const root=resolve(import.meta.dirname,'..'),packaged=existsSync(join(root,'starport-release.json'));
  const data=packaged?(await import('../src/install-layout.mjs')).dataDirectory(root):resolve(process.env.HARNESS_HUB_DATA||join(root,'.data'));
  const configFile=join(data,'server.json');
  const readConfig=()=>readFile(configFile,'utf8').catch(error=>{
    if(explicit&&error.code==='ENOENT')return null;
    throw error;
  });
  if(explicit)await mkdir(data,{recursive:true});
  const requestedConfig=forceShutdown?await readConfig():null;
  const release=await acquireRestartLock(data,{supersedeOutdated:true,supersedeWaiting:forceShutdown});
  if(!release){
    if(stopOnly)throw new Error('Starport restart or shutdown is already in progress (idle-restart.lock)');
    if(launchIfStopped){
      log('Starport is already handling a restart or shutdown request. Wait for that operation to finish.');
      process.exitCode=2;
    }
    return;
  }
  const {verifyLock,supersededPid}=release;
  if(supersededPid)log(`Replaced ${forceShutdown?'waiting':'outdated'} Starport restart watcher (PID ${supersededPid}).`);
  let config,port,base;
  const launch=async()=>{
    await verifyLock();
    if(!explicit&&config){
      const stopped=await readFile(join(data,'windows-desktop-stop.json'),'utf8').then(JSON.parse).catch(()=>null);
      if(stopped?.pid===config.pid&&stopped.startedAt===config.startedAt)return;
    }
    log('Starting Starport...');
    const launcher=spawn(process.execPath,[join(root,'scripts','launch.mjs'),'--no-open'],{cwd:root,env:{...process.env,HARNESS_HUB_PORT:String(port),HARNESS_HUB_DATA:data},windowsHide:true,stdio:explicit?'inherit':'ignore'});
    const code=await new Promise((resolve,reject)=>{launcher.once('error',reject);launcher.once('exit',resolve);});
    if(code!==0)throw new Error('Starport launcher failed');
  };
  const record=async(state,snapshot,error)=>{
    await verifyLock();
    if(!config||!Number.isInteger(port)||!Number.isSafeInteger(config.pid))return;
    const at=new Date().toISOString();
    const failure=error?{error:error.message}:null;
    const publicFile=join(root,'public',`runtime-update-${port}.json`);
    await writeStatus(join(data,'subagent-update.json'),{state,at,pid:config.pid,port,watcherPid:process.pid,lockId:release.id,...failure});
    if(!packaged)await writeStatus(publicFile,{state,at,serverPid:config.pid,active:snapshot?.runtime?.activeTasks??snapshot?.state?.active?.length??null,workflows:snapshot?.runtime?.runningWorkflows??snapshot?.workflows?.running?.length??null,...failure});
  };
  const checkIdentity=health=>{
    if((health.pid!==undefined&&health.pid!==config.pid)||
      (config.startedAt!==undefined&&health.startedAt!==config.startedAt))
      throw Object.assign(new Error('Server already changed'),{changed:true});
  };
  const verifyConfig=async()=>{
    await verifyLock();
    const identity=JSON.parse(await readConfig());
    if(!identity)throw Object.assign(new Error('Server already changed'),{changed:true});
    if(identity.pid!==config.pid||identity.port!==config.port||identity.startedAt!==config.startedAt||
      typeof identity.root!=='string'||resolve(identity.root)!==root||
      forceShutdown&&identity.shutdownToken!==config.shutdownToken)throw Object.assign(new Error('Server already changed'),{changed:true});
  };
  const readSnapshot=async signal=>{
    await verifyConfig();
    const snapshot=await readHubSnapshot(base,root,{signal});
    checkIdentity(snapshot.health);
    return snapshot;
  };
  try{
    const raw=forceShutdown?requestedConfig:await readConfig();
    config=raw===null?null:JSON.parse(raw);
    port=config?.port??Number(process.env.HARNESS_HUB_PORT||3210);
    if(!Number.isInteger(port)||port<=0||port>65535)throw new Error('Invalid Starport port');
    if(raw!==null&&(typeof config?.root!=='string'||resolve(config.root)!==root||
      !Number.isSafeInteger(config.pid)||config.pid<=0))throw new Error('Server identity mismatch');
    base=`http://127.0.0.1:${port}`;
    if(forceShutdown){
      if(config)await verifyConfig();
      else if(await readConfig()!==null)throw Object.assign(new Error('Server already changed'),{changed:true});
    }
    if(explicit){
      const health=await probeServer(base,port,root);
      if(!health){
        if(config&&processAlive(config.pid))throw new Error(`Starport PID ${config.pid} is still running but /health is unreachable`);
        if(launchIfStopped){await launch();await record('updated');log('Starport started.');}
        else{await record('stopped');log('Starport is already stopped.');}
        return;
      }
      if(!config||!processAlive(config.pid))throw new Error('Cannot verify the running Starport server against server.json');
      checkIdentity(health);
    }
    // One deadline for the immediate check and every idle/409 retry.
    const deadline=waitMs===null?Infinity:performance.now()+waitMs;
    const remaining=()=>{
      const ms=deadline-performance.now();
      if(ms<=0)throw new Error('Timed out waiting for Starport to become idle');
      return ms;
    };
    const wait=async ms=>{await delay(Math.min(ms,remaining()));remaining();};
    const readWithinDeadline=async()=>{
      const ms=remaining();
      const signal=ms<=2_147_483_647?AbortSignal.timeout(Math.ceil(ms)):undefined;
      try{return await readSnapshot(signal);}
      finally{remaining();}
    };
    let stoppedWithFallback=false;
    const stop=async()=>{
      await record('restarting');
      remaining();
      await verifyLock();
      try{
        const mode=await stopServer(config.pid,{data,root,port,gracefulOnly:true,verifyLock:async()=>{await verifyLock();remaining();}});
        stoppedWithFallback=mode==='legacy-edge';
        return true;
      }
      catch(error){if(error.status!==409)throw error;return false;}
    };
    let stopped=false;
    if(forceShutdown){
      await record('restarting');
      await delay(200);
      await verifyConfig();
      await stopServer(config.pid,{data,root,port,forceShutdown,verifyLock:verifyConfig});
      stopped=true;
    }else if(args.includes('--immediate')){
      await record('restarting');
      await wait(200);
      const snapshot=await readWithinDeadline().catch(error=>{if(error.changed)throw error;return null;});
      remaining();
      if(canRestart(snapshot,root))stopped=await stop();
    }
    if(!stopped){log('Waiting for all Starport tasks to finish...');await record('waiting-for-idle');}
    const readWaiting=async()=>{
      let snapshot;
      try{snapshot=await readWithinDeadline();return snapshot;}
      finally{await record('waiting-for-idle',snapshot);}
    };
    while(!stopped){
      await waitForIdle(readWaiting,{root,wait:()=>wait(5000)});
      // Recheck immediately before acting, after at least ten seconds idle.
      if(!canRestart(await readWithinDeadline(),root))continue;
      remaining();
      stopped=await stop();
      if(!stopped)await record('waiting-for-idle');
    }
    if(stopOnly){
      await record('stopped');
      log(forceShutdown?'Starport stopped.':stoppedWithFallback?'Legacy Starport stopped after verifying it was idle.':'Starport stopped gracefully.');
      return;
    }
    await launch();
    await record('updated');
    log('Starport restarted.');
  }catch(error){
    if(error.lockLost){log(error.message);if(explicit)process.exitCode=2;return;}
    if(error.changed&&(!explicit||forceShutdown)){await record('server-already-changed');return;}
    await record('error',null,error);throw error;
  }finally{await release();}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{console.error(error.message);process.exitCode=1;});
