import assert from 'node:assert/strict';
import test from 'node:test';
import {EventEmitter} from 'node:events';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {runInNewContext} from 'node:vm';

const host=readFileSync(new URL('live.cjs',import.meta.url),'utf8');
const script=readFileSync(new URL('preload.cjs',import.meta.url),'utf8');
const file=fileURLToPath(new URL('test page.html',import.meta.url));
const url=pathToFileURL(file).href;
function fixture(){
  const module={},tasks=new Map(),sent=[],captures=[];
  const timer=(fn,ms)=>{tasks.set(fn,ms);return fn;};
  const elapsed=ms=>[...tasks].find(a=>a[1]===ms)?.[0]?.();
  const clear=fn=>tasks.delete(fn);
  runInNewContext(host,{module,require:createRequire(import.meta.url),process:{platform:'win32'},
    setInterval:timer,setTimeout:timer,clearInterval:clear,clearTimeout:clear});
  const prefs={contextIsolation:true,sandbox:true,nodeIntegration:false,webSecurity:true};
  const wc=Object.assign(new EventEmitter(),{getURL:()=>url,isDestroyed:()=>false,
    mainFrame:{frames:[],url},isLoadingMainFrame:()=>false,getLastWebPreferences:()=>prefs,
    send:(...args)=>sent.push(args),capturePage:async(...args)=>captures.push(args)});
  const win=Object.assign(new EventEmitter(),{title:'Test',webContents:wc,isDestroyed:()=>false,
    isVisible:()=>true,isMinimized:()=>false,getTitle:()=>win.title,setTitle:s=>{win.title=s;}});
  return {prefs,tasks,sent,captures,wc,win,elapsed,start:(options={})=>module.exports.enable(win,{file,...options})};
}

test('host checks the principal, configuration and visible window before arming',()=>{
  for(const prefs of [{sandbox:false},{contextIsolation:false},{webSecurity:false},{nodeIntegration:true},
    {nodeIntegrationInSubFrames:true},{webviewTag:true},{allowRunningInsecureContent:true}]){
    const f=fixture();
    Object.assign(f.prefs,prefs);
    assert.throws(()=>f.start());assert.equal(f.sent.length,0);
  }
  for(const change of [
    f=>f.win.isMinimized=()=>true,f=>f.win.isVisible=()=>false,
    f=>f.wc.getLastWebPreferences=null,f=>f.wc.mainFrame.frames=[{}],f=>f.wc.isLoadingMainFrame=()=>true,
    f=>f.wc.getURL=()=>'https://example.invalid/',f=>f.wc.mainFrame.url=url+'#other',
  ]){
    const f=fixture();change(f);assert.throws(()=>f.start());assert.equal(f.win.title,'Test');
  }
  for(const options of [{file:'relative.html'},{ttlMs:Infinity},{ttlMs:900001},{ttlMs:4999}]){
    const f=fixture();assert.throws(()=>f.start(options));assert.equal(f.tasks.size,0);
  }
});
test('independent, one-at-a-time sessions end on a timer, user stop or document change',async()=>{
  for(const cut of [f=>f.stop(),f=>f.elapsed(300000),f=>f.wc.emit('did-start-navigation'),
    f=>f.wc.emit('frame-created'),f=>f.wc.emit('render-process-gone'),f=>f.wc.emit('destroyed'),
    f=>f.win.emit('closed'),f=>{f.wc.mainFrame.frames=[{}];return f.elapsed(175);}]){
    const f=fixture();f.stop=f.start();
    assert.match(f.win.title,/^\[WBA Live [a-f0-9]{8}\] Test$/);
    assert.throws(()=>f.start());
    const [channel,key,now]=f.sent[0];
    assert.equal(channel,'windows-background:live-v1');assert.match(key,/^[0-9a-f]{24}$/);
    assert.ok(f.win.title.includes(key.slice(0,8)));assert.ok(Math.abs(now-Date.now())<2000);
    await f.elapsed(175);assert.equal(f.captures.length,0);
    await cut(f);f.stop();
    assert.deepEqual(f.sent.at(-1),[channel,key,0]);
    assert.deepEqual([f.win.title,f.tasks.size,f.win.eventNames().length,f.wc.eventNames().length],['Test',0,0,0]);
  }
  const f=fixture(),stop=f.start(),first=f.win.title;
  stop();const stop2=f.start();
  assert.notEqual(first,f.win.title);
  f.win.title='Changed';await f.elapsed(175);stop2();assert.equal(f.win.title,'Changed');
});
test('only the minimized app refreshes one CSS pixel and failures cause disarm',async()=>{
  const f=fixture();
  f.start();f.win.isMinimized=()=>true;
  await Promise.all([f.elapsed(175),f.elapsed(175)]);
  assert.deepEqual(JSON.parse(JSON.stringify(f.captures)),
    [[{x:0,y:0,width:1,height:1},{stayHidden:true,stayAwake:false}]]);
  f.wc.capturePage=async()=>{throw Error('window closed');};
  await f.elapsed(175);assert.equal(f.tasks.size,0);assert.equal(f.win.title,'Test');
});
test('preload exposes no method and ignores foreign or malformed session data',()=>{
  for(const mode of ['local','subframe','insecure','remote','isolated','collision']){
    const ipc=new EventEmitter(),nodes=[];
    const window={location:{protocol:mode==='remote'?'https:':'file:'}};
    window.top=mode==='subframe'?{}:window;
    const document={getElementById:()=>mode==='collision'?{}:null,body:{appendChild:n=>nodes.push(n)},
      createElement:()=>({style:{},isConnected:true,setAttribute(k,v){this[k]=v;},remove(){nodes.pop();}})};
    runInNewContext(script,{require:()=>({ipcRenderer:ipc}),process:{isMainFrame:true,sandboxed:mode!=='insecure',contextIsolated:mode!=='isolated'},document,window});
    const emit=(key,at)=>ipc.emit('windows-background:live-v1',{},key,at);
    const key='a'.repeat(24),now=Date.now();
    emit(key,now-2000);emit('unknown',now);assert.equal(nodes.length,0);
    emit(key,now);
    if(mode!=='local'){assert.equal(nodes.length,0);continue;}
    assert.equal(nodes.length,1);assert.equal(nodes[0].id,'wba-live-v1');
    emit('b'.repeat(24),now+1);emit('b'.repeat(24),0);
    assert.equal(nodes[0]['aria-label'],'WB1-'+key+'-'+now);
    emit(key,0);assert.equal(nodes.length,0);assert.deepEqual(Object.keys(window),['location','top']);
  }
});
