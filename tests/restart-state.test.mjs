import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import vm from 'node:vm';
import { acquireRestartLock } from '../scripts/restart-when-idle.mjs';

test('only one idle updater owns a data directory and an exited watcher is recoverable', async t => {
  const data=mkdtempSync(join(tmpdir(),'starport-restart-lock-'));
  t.after(()=>rmSync(data,{recursive:true,force:true}));
  const first=await acquireRestartLock(data);
  assert.equal(typeof first,'function');
  assert.equal(await acquireRestartLock(data),null);
  await first();assert.equal(existsSync(join(data,'idle-restart.lock')),false);
  writeFileSync(join(data,'idle-restart.lock'),JSON.stringify({pid:987654321,id:'exited'}));
  const recovered=await acquireRestartLock(data,{alive:()=>false});
  assert.equal(typeof recovered,'function');await recovered();
  // An owner must not delete a lock that another process has since acquired.
  const release=await acquireRestartLock(data);
  writeFileSync(join(data,'idle-restart.lock'),JSON.stringify({pid:process.pid,id:'other'}));
  await release();assert.equal(JSON.parse(readFileSync(join(data,'idle-restart.lock'))).id,'other');
});

function settingsFixture({active=2,pending=true,updated=false}={}) {
  const nodes=new Map();
  const node=id=>{if(!nodes.has(id))nodes.set(id,{hidden:true,textContent:'',dataset:{},classList:{remove(){}},addEventListener(){}});return nodes.get(id);};
  const tabs=['general','context'].map(name=>({dataset:{settingsTab:name},setAttribute(){},getAttribute(){return 'settings-'+name;},addEventListener(){}}));
  const status=node('context-update-status');
  const dialog=node('settings-dialog');dialog.open=false;dialog.showModal=()=>{dialog.open=true;};dialog.querySelectorAll=()=>tabs;dialog.querySelector=()=>({scrollTop:0});
  const state={updated},timer={callback:null,cleared:0};
  const context=vm.createContext({document:{getElementById:node},location:{port:'3210'},t:(s,v={})=>s.replace('{count}',v.count),api:async p=>{if(p==='/context/settings'){if(!state.updated)throw new Error('没有这个接口');return {};}return {active:Array.from({length:active},(_,i)=>String(i))};},fetch:async p=>({ok:true,json:async()=>p==='/health'?{pid:123}:pending?{serverPid:123,state:'waiting-for-idle',at:new Date().toISOString()}:null}),setInterval:cb=>{timer.callback=cb;return 1;},clearInterval:()=>timer.cleared++,renderConnections(){},Date});
  vm.runInContext(readFileSync(new URL('../public/world-keybinds.js',import.meta.url),'utf8'),context);
  // The player-skin renderer has its own tests. This fixture has no DOM for its cards.
  context.StarportWorldPlayerSkins={mountPlayerSkinCards:()=>({render(){}})};
  context.window={addEventListener(){}};
  vm.runInContext(readFileSync(new URL('../public/settings.js',import.meta.url),'utf8'),context);
  return {context,status,dialog,state,timer};
}
test('missing context API keeps a persistent queued-update explanation and detects recovery',async()=>{
  const {context,status,dialog,state,timer}=settingsFixture();
  context.StarportSettings.open('context');
  context.StarportSettings.contextUnavailable();await new Promise(r=>setImmediate(r));
  assert.equal(dialog.open,true);assert.equal(status.hidden,false);
  assert.match(status.textContent,/还有 2 个对话任务/);assert.match(status.textContent,/自动更新/);
  const loaded=[];
  context.StarportContextSettings={load:settings=>loaded.push(settings)};
  state.updated=true;await timer.callback();assert.equal(status.hidden,true);assert.deepEqual(loaded,[{}]);assert.ok(timer.cleared);
});
test('without a live updater heartbeat the UI does not claim an automatic restart is queued',async()=>{
  const {context,status}=settingsFixture({pending:false});
  context.StarportSettings.open('context');
  context.StarportSettings.contextUnavailable();await new Promise(r=>setImmediate(r));
  assert.match(status.textContent,/关闭窗口不会停止后台任务/);assert.doesNotMatch(status.textContent,/会自动更新/);
});

function runtimeFixture({mobile=false,legacy=false,updateAvailable=false,busyCount=0,nativeConfirm=false,managed=false}={}){
  const nodes=new Map(),listeners=new Map(),timers=new Map(),calls=[],notices=[];
  const node=id=>{
    if(!nodes.has(id))nodes.set(id,{hidden:true,disabled:false,dataset:{},addEventListener(event,handler){this[event]=handler;}});
    return nodes.get(id);
  };
  const status=(state=null,options={})=>({
    pid:12,startedAt:1000,updateAvailable,busy:busyCount>0,busyCount,
    restart:{state,scheduled:!!state,at:state?'plan-start':null},...options
  });
  const state={status:status(),health:{app:'harness-hub',pid:12,startedAt:1000},dialog:false,reloads:0,refreshes:0};
  const document={
    hidden:false,getElementById:node,addEventListener:(name,handler)=>listeners.set(name,handler),
    querySelector:selector=>selector==='dialog[open]'?(state.dialog?{}:null):mobile?{content:'1'}:null
  };
  let now=1000,id=0;
  const context=vm.createContext({
    __STARPORT_DESKTOP__:managed?{managesRestart:true}:undefined,
    document,Date:{now:()=>now},AbortSignal,StarportWorldDock:{coversMainView:false},
    StarportUI:nativeConfirm?undefined:{
      confirmDialog(dialog){state.confirmation=dialog;state.dialog=true;},
      closeDialog(){state.dialog=false;}
    },
    confirm:text=>{state.confirmation=text;return state.accept;},
    t:(s,values={})=>s.replace('{count}',values.count),toast:(s,{count}={})=>notices.push(s.replace('{count}',count)),
    api:async(path,method,data)=>{
      calls.push({path,method,mode:data?.mode});
      if(legacy)throw Object.assign(new Error('Missing route'),{status:404});
      if(method==='POST'){
        await state.postGate;
        const busy=state.status.busy&&data.mode!=='force';
        return state.status={...status(busy?'waiting-for-idle':'restarting'),mode:busy?'scheduled':'restarting'};
      }
      return state.status;
    },
    fetch:async path=>{calls.push({path});return {ok:true,json:async()=>state.health};},
    refreshLocalToken:async()=>{state.refreshes++;},location:{reload(){state.reloads++;}},
    setTimeout:(handler,ms)=>{timers.set(++id,{handler,ms});return id;},clearTimeout:timer=>timers.delete(timer)
  });
  vm.runInContext(readFileSync(new URL('../public/runtime-restart.js',import.meta.url),'utf8'),context);
  const runtime=context.StarportRuntime;
  const tick=async(ms,jump=ms)=>{
    const entry=[...timers].find(([,timer])=>timer.ms===ms);
    assert.ok(entry,`Missing ${ms} ms timer`);
    const [key,timer]=entry;
    timers.delete(key);
    now+=jump;
    await timer.handler();
  };
  return {runtime,node,calls,notices,state,status,tick,document,listeners,timers,world:context.StarportWorldDock};
}

test('the managed page waits for the native version check and does not refresh under immersion',async()=>{
  const {runtime,state,status,listeners,timers,tick,world}=runtimeFixture({managed:true});
  runtime.start();
  await runtime.refresh();
  runtime.receive(status('restarting'));
  state.health={app:'harness-hub',pid:13,startedAt:2000};
  await tick(600);
  assert.equal([...timers.values()].some(timer=>timer.ms===450),false);
  world.immersive=true;
  listeners.get('starport-desktop-runtime-ready')();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(state.reloads,0);
  assert.equal([...timers.values()].some(timer=>timer.ms===450),false);
  world.immersive=false;
  listeners.get('starport-world-coverage')();
  await tick(450);
  assert.equal(state.reloads,1);
});

test('runtime settings stay visible and the topbar pill appears only for updates and restarts',async()=>{
  const {runtime,node,state,status,tick}=runtimeFixture();
  runtime.start();
  await runtime.refresh();
  assert.equal(node('settings-runtime-row').hidden,false);
  assert.equal(node('runtime-update-pill').hidden,true);
  assert.equal(node('runtime-restart-btn').textContent,'重启星港');
  state.status=status(null,{updateAvailable:true});
  await tick(30000);
  assert.equal(node('runtime-update-pill').hidden,false);
  assert.equal(node('runtime-update-label').textContent,'重启更新');
  runtime.receive(status());
  assert.equal(node('runtime-update-pill').hidden,true);
});

test('busy restart queues once and switches from status polling to health polling when idle',async()=>{
  const {runtime,node,state,status,calls,notices,tick}=runtimeFixture({updateAvailable:true,busyCount:3});
  runtime.start();
  await runtime.refresh();
  assert.equal(node('runtime-update-label').textContent,'待更新');
  await node('runtime-restart-btn').click();
  await node('runtime-update-pill').click();
  assert.deepEqual(calls.filter(call=>call.method==='POST'),[{path:'/runtime/restart',method:'POST',mode:'auto'}]);
  assert.match(notices[0],/3 个任务运行中/);
  assert.equal(node('runtime-update-label').textContent,'空闲后重启 · 3');
  assert.equal(node('runtime-restart-btn').disabled,true);
  assert.equal(calls.some(call=>call.path==='/health'),false);
  state.status=status('restarting',{busy:false,busyCount:0});
  await tick(2500);
  state.health.startedAt++;
  await tick(600);
  await tick(450);
  assert.equal(state.reloads,1);
});

test('idle restart polls health until a new identity appears and reloads from settings',async()=>{
  const {runtime,node,state,notices,calls,tick}=runtimeFixture();
  runtime.start();
  await runtime.refresh();
  state.dialog=true;
  await node('runtime-restart-btn').click();
  assert.equal(node('runtime-restart-btn').textContent,'正在重启…');
  await tick(600);
  assert.equal(state.reloads,0);
  state.health.pid++;
  await tick(600);
  await tick(450);
  assert.equal(calls.filter(call=>call.path==='/health').length,2);
  assert.equal(state.reloads,1);
  assert.equal(notices.at(-1),'星港已重新上线');
});

test('an external restart refreshes authentication and waits for open dialogs to close',async()=>{
  const {runtime,state,status,notices,listeners,tick}=runtimeFixture();
  runtime.start();
  await runtime.refresh();
  state.dialog=true;
  state.status=status(null,{pid:13});
  await tick(30000);
  assert.equal(state.refreshes,1);
  assert.equal(state.reloads,0);
  assert.match(notices.at(-1),/关闭弹窗/);
  state.dialog=false;
  listeners.get('close')();
  await tick(450);
  assert.equal(state.reloads,1);
});

test('polling pauses when hidden or covered by the world and checks once when uncovered',async()=>{
  const {runtime,calls,document,world,listeners,timers}=runtimeFixture();
  runtime.start();
  await runtime.refresh();
  document.hidden=true;
  listeners.get('visibilitychange')();
  assert.equal(timers.size,0);
  world.coversMainView=true;
  document.hidden=false;
  await listeners.get('visibilitychange')();
  assert.equal(calls.length,1);
  world.coversMainView=false;
  await listeners.get('starport-world-coverage')();
  assert.equal(calls.length,2);
});

test('a restart timeout restores the action and presents a brief error',async()=>{
  const {runtime,node,tick,notices,state}=runtimeFixture();
  runtime.start();
  await runtime.refresh();
  await node('runtime-restart-btn').click();
  await tick(600,45001);
  assert.equal(state.reloads,0);
  assert.equal(node('runtime-restart-btn').disabled,false);
  assert.equal(node('runtime-force-restart-btn').disabled,false);
  assert.match(notices.at(-1),/45 秒/);
});

test('remote mobile hides both controls and makes no runtime requests',()=>{
  const {runtime,node,calls,timers}=runtimeFixture({mobile:true});
  runtime?.start();
  assert.equal(runtime,null);
  assert.equal(node('settings-runtime-row').hidden,true);
  assert.equal(node('runtime-update-pill').hidden,true);
  assert.equal(typeof node('runtime-force-restart-btn').click,'undefined');
  assert.equal(calls.length+timers.size,0);
});

test('a 404 hides the update pill silently and explains the first manual restart on click',async()=>{
  const {runtime,node,notices,calls,state}=runtimeFixture({legacy:true});
  runtime.start();
  await runtime.refresh();
  assert.equal(node('runtime-update-pill').hidden,true);
  assert.equal(node('settings-runtime-row').hidden,false);
  assert.deepEqual(notices,[]);
  await node('runtime-force-restart-btn').click();
  assert.match(notices[0],/先手动重启/);
  assert.equal(state.confirmation,undefined);
  assert.equal(calls.some(call=>call.method==='POST'),false);
  await node('runtime-restart-btn').click();
  assert.match(notices[0],/先手动重启/);
  assert.equal(node('runtime-restart-btn').disabled,false);
});

test('force restart takes over a queued restart after confirmation and reloads after health changes',async()=>{
  const {runtime,node,state,calls,status,tick,notices}=runtimeFixture({busyCount:2});
  state.status=status('waiting-for-idle');
  runtime.start();
  await runtime.refresh();
  const force=node('runtime-force-restart-btn');
  assert.equal(force.textContent,'强制重启');
  assert.equal(force.disabled,false);
  assert.equal(node('runtime-restart-btn').disabled,true);
  force.click();
  assert.equal(state.confirmation.title,'强制重启星港？');
  assert.equal(state.confirmation.danger,true);
  assert.match(state.confirmation.text,/中断 2 个运行中的任务.*进度会丢失/);
  state.dialog=false;
  assert.equal(calls.some(call=>call.method==='POST'),false);
  force.click();
  const {promise,resolve}=Promise.withResolvers();
  state.postGate=promise;
  const submitted=state.confirmation.action();
  assert.equal(state.dialog,false);
  assert.equal(force.disabled,true);
  assert.equal(node('runtime-restart-btn').textContent,'正在重启…');
  assert.equal(node('runtime-service-status').textContent,'正在重启…');
  assert.equal(node('runtime-update-label').textContent,'重启中…');
  assert.deepEqual(calls.filter(call=>call.method==='POST'),[{path:'/runtime/restart',method:'POST',mode:'force'}]);
  resolve();
  await submitted;
  assert.equal(force.disabled,true);
  await tick(600);
  state.health.pid++;
  await tick(600);
  assert.equal(force.disabled,true);
  await tick(450);
  assert.equal(state.reloads,1);
  assert.equal(notices.at(-1),'星港已重新上线');
});

test('a failed force restart restores the pending idle restart',async()=>{
  const {runtime,node,state,status,notices}=runtimeFixture({busyCount:2});
  state.status=status('waiting-for-idle');
  runtime.start();
  await runtime.refresh();
  const force=node('runtime-force-restart-btn');
  const idle=node('runtime-restart-btn');
  const description=node('runtime-service-status');
  const {promise,reject}=Promise.withResolvers();
  state.postGate=promise;
  force.click();
  const submitted=state.confirmation.action();
  assert.equal(idle.textContent,'正在重启…');
  assert.equal(description.textContent,'正在重启…');
  reject(new Error('Restart request failed'));
  await submitted;
  assert.equal(force.disabled,false);
  assert.equal(idle.disabled,true);
  assert.equal(idle.textContent,'等待空闲重启…');
  assert.equal(description.textContent,'还有 2 个任务运行中，全部结束后自动重启。');
  assert.equal(notices.at(-1),'星港重启失败，请重试。');
});

test('force restart uses native confirmation at idle and recovers from a timeout',async()=>{
  const {runtime,node,state,calls,tick}=runtimeFixture({nativeConfirm:true});
  runtime.start();
  await runtime.refresh();
  const force=node('runtime-force-restart-btn');
  await force.click();
  assert.match(state.confirmation,/任何正在运行的工作都会中断/);
  assert.equal(calls.some(call=>call.method==='POST'),false);
  state.accept=true;
  await force.click();
  assert.equal(force.disabled,true);
  await tick(600,45001);
  assert.equal(force.disabled,false);
});

test('the immediate UI returns to a queued restart when the watcher detects new work',async()=>{
  const {runtime,node,state,status,tick}=runtimeFixture();
  runtime.start();
  await runtime.refresh();
  await node('runtime-restart-btn').click();
  state.status=status('waiting-for-idle',{busy:true,busyCount:2});
  await tick(600,2600);
  assert.equal(node('runtime-update-label').textContent,'空闲后重启 · 2');
  assert.equal(node('runtime-restart-btn').disabled,true);
  assert.equal(state.reloads,0);
});

test('all runtime status and restart messages have English labels',()=>{
  const i18n=vm.runInNewContext(readFileSync(new URL('../public/i18n.js',import.meta.url),'utf8')+'\nStarportI18n;');
  const source=readFileSync(new URL('../public/runtime-restart.js',import.meta.url),'utf8');
  const labels=[...source.matchAll(/'([^'\n]+)'/g)].map(([,label])=>label).filter(label=>/\p{Script=Han}/u.test(label));
  assert.ok(labels.length>15);
  for(const label of labels)assert.ok(Object.hasOwn(i18n.english,label),label);
});
