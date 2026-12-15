import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createHub } from '../src/server.mjs';
import { FileActions } from '../src/files.mjs';
import { PROVIDERS } from '../src/providers.mjs';

const edge=process.env.STARPORT_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const options={skip:!existsSync(edge),timeout:50000};
const svg=width=>`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="24"><rect width="100%" height="100%" fill="steelblue"/></svg>`;
const picture='diagram.svg';
const duplicate='result%20#L12.svg';
const source=name=>`document.querySelector('[data-file-reference='+CSS.escape(${JSON.stringify(name)})+']')`;
const preview='document.querySelector(".file-image-dialog")';
const choice='document.querySelector(".file-choice-dialog[open]")';

async function until(check,label){
  const end=Date.now()+12000;
  do{if(await check())return;await delay(60);}while(Date.now()<end);
  assert.fail(label);
}

async function browser(t,profile){
  const child=spawn(edge,['--headless=new', '--mute-audio','--remote-debugging-port=0','--no-first-run','--disable-background-networking',
    '--disable-gpu','--no-sandbox','--user-data-dir='+profile,'about:blank'],{stdio:'ignore',windowsHide:true});
  const exited=once(child,'exit');
  let socket;
  t.after(async()=>{socket?.close();if(child.exitCode===null)child.kill();await exited;});
  let port;
  await until(async()=>{
    try{port=Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);}catch{}
    return port;
  },'Headless Chromium did not start');
  const pages=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  socket=new WebSocket(pages.find(page=>page.type==='page').webSocketDebuggerUrl);
  await once(socket,'open',{signal:AbortSignal.timeout(8000)});
  const responses=[],requests=[],pending=new Map();
  let id=0;
  socket.onmessage=event=>{
    const data=JSON.parse(event.data);
    if(data.method==='Network.responseReceived')responses.push(data.params.response);
    if(data.method==='Network.requestWillBeSent')requests.push(data.params.request);
    pending.get(data.id)?.(data);
  };
  const call=(method,params)=>new Promise((resolve,reject)=>{
    const current=++id;
    const timer=setTimeout(()=>{pending.delete(current);reject(Error('DevTools timeout: '+method));},12000);
    pending.set(current,data=>{
      clearTimeout(timer);pending.delete(current);
      if(data.error)reject(Error(data.error.message));else resolve(data.result);
    });
    socket.send(JSON.stringify({id:current,method,params}));
  });
  const evaluate=async expression=>{
    const data=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(data.exceptionDetails)throw Error(data.exceptionDetails.exception?.description||data.exceptionDetails.text);
    return data.result.value;
  };
  await call('Page.enable');await call('Network.enable');
  await call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
  return {call,evaluate,responses,requests};
}

async function fixture(t,{upgrade=false,quota}={}){
  const dir=await mkdtemp(join(tmpdir(),'starport-image-preview-'));
  const desktopOpens=[];
  const hub=createHub({dataDir:join(dir,'data'),port:0,mobilePort:0,
    registry:{list:async()=>[{...PROVIDERS.codex,installed:true}],resolve:()=>({}),probe:async()=>({loggedIn:true})},
    fileActions:new FileActions({launch:async(action,path)=>{desktopOpens.push({action,path});return {ok:true};}}),
    mobileOptions:{scan:()=>({lan:[{name:'Loopback',ip:'127.0.0.1'}]}),probe:async()=>({})}});
  t.after(()=>hub.close());
  const workspace=join(dir,'workspace');
  await mkdir(workspace);
  await Promise.all(['a','b'].map(folder=>mkdir(join(workspace,folder))));
  const imagePath=join(workspace,picture),selected=join(workspace,'b',duplicate);
  const duplicateRef=encodeURIComponent(duplicate);
  await Promise.all([[imagePath,100],[join(workspace,'a',duplicate),80],[selected,90],
    [join(workspace,'unseen.svg'),64]].map(([path,width])=>writeFile(path,svg(width))));
  const chat=hub.store.newChat({project_bound:true,world_visible:false,title:'Image preview test',workspace});
  hub.store.message(chat.id,'assistant','codex',`[Diagram](${picture}) · [Unseen](unseen.svg) · [Select a result](${duplicateRef})`);
  const desktop='http://127.0.0.1:'+await hub.listen();
  const admin=(path,method,body)=>fetch(desktop+'/api/mobile/'+path,{method,headers:{'X-Hub-Token':hub.token},body:body&&JSON.stringify(body)});
  assert.equal((await admin('config','PATCH',{enabled:true})).status,200);
  const root='http://127.0.0.1:'+hub.mobileServer.address().port;
  const {code}=await (await admin('pair-code','POST')).json();
  const pair=await fetch(root+'/api/mobile/pair',{method:'POST',body:JSON.stringify({code})});
  assert.equal(pair.status,200);
  const device=await pair.json();
  const cdp=await browser(t,join(dir,'browser'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:200}));
  const {call,evaluate}=cdp;
  if(quota)await call('Storage.overrideQuotaForOrigin',{origin:root,quotaSize:quota});
  await call('Network.setCookie',{url:root,name:'starport_device',value:device.deviceToken,httpOnly:true});
  const dbName='starport-mobile-'+device.computerId;
  if(upgrade){
    await call('Page.navigate',{url:root+'/mobile/auth.html'});
    await until(()=>evaluate('location.pathname==="/mobile/auth.html"'),'Seed page did not load');
    await evaluate(`new Promise((resolve,reject)=>{
      const request=indexedDB.open(${JSON.stringify(dbName)},1);
      request.onupgradeneeded=()=>{
        request.result.createObjectStore('state').put('keep','legacy');
        request.result.createObjectStore('chats').createIndex('seenAt','seenAt');
        request.result.createObjectStore('outbox');
      };
      request.onerror=()=>reject(request.error);
      request.onsuccess=()=>{request.result.close();resolve()};
    })`);
  }
  const openChat=async base=>{
    await call('Page.navigate',{url:base+'/'});
    await until(()=>evaluate('location.origin==='+JSON.stringify(base)+' && document.readyState==="complete" && typeof state!=="undefined" && state.chats.some(chat=>chat.id==='+JSON.stringify(chat.id)+')'), 'Workbench did not load');
    await evaluate('openChat('+JSON.stringify(chat.id)+')');
    await until(()=>evaluate('Boolean('+source(picture)+')'),'Partner link did not render');
  };
  await openChat(root);
  return {...cdp,root,desktop,admin,device,dbName,desktopOpens,chat,imagePath,selected,duplicateRef,openChat};
}

const click=(evaluate,name)=>evaluate('void '+source(name)+'.click()');
async function tap(call,evaluate,name,hold=0){
  const point=await evaluate(`(()=>{
    const link=${source(name)};link.scrollIntoView({block:'center',behavior:'instant'});
    const box=link.getBoundingClientRect();return {x:box.x+box.width/2,y:box.y+box.height/2};
  })()`);
  await call('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]});
  if(hold)await delay(hold);
  await call('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
}
const close=evaluate=>evaluate('StarportFiles.closePreview()');
const shows=(evaluate,width)=>until(()=>evaluate(`${preview}?.open && !${preview}.querySelector('img').hidden && ${preview}.querySelector('img').naturalWidth===${width}`),'Preview did not render at width '+width);
const imageResponse=row=>new URL(row.url).pathname==='/api/files/image';
const network=(call,offline)=>call('Network.emulateNetworkConditions',{offline,latency:0,downloadThroughput:-1,uploadThroughput:-1});

test('phone links load on demand, revalidate cached bytes, zoom, and fall back offline; desktop still opens the file',options,async t=>{
  const {call,evaluate,responses,requests,desktop,desktopOpens,openChat,imagePath}=await fixture(t);
  assert.equal(requests.filter(imageResponse).length,0);
  await tap(call,evaluate,picture);await shows(evaluate,100);
  await until(()=>evaluate('StarportMobileOffline.imageCount().then(count=>count===1)'),'Image was not cached');
  assert.deepEqual(desktopOpens,[]);
  await evaluate(`${preview}.querySelector('img').click()`);
  assert.equal(await evaluate(`${preview}.querySelector('.file-image-stage').classList.contains('is-zoomed')`),true);
  await close(evaluate);
  await click(evaluate,picture);await shows(evaluate,100);
  assert.deepEqual(responses.filter(imageResponse).map(row=>row.status),[200,304]);
  await close(evaluate);await writeFile(imagePath,svg(140));
  await click(evaluate,picture);await shows(evaluate,140);
  assert.deepEqual(responses.filter(imageResponse).map(row=>row.status),[200,304,200]);
  await until(()=>evaluate(`StarportMobileOffline.readImageByPath(${JSON.stringify(imagePath)}).then(row=>row?.blob.text()).then(text=>text?.includes('width="140"'))`),'Refreshed bytes were not cached');
  await close(evaluate);
  await call('Network.setBlockedURLs',{urls:['*/api/*']});await network(call,true);
  await until(()=>evaluate('!navigator.onLine && !StarportMobileOffline.online'),'Phone did not go offline');
  await click(evaluate,picture);await shows(evaluate,140);
  assert.equal(await evaluate(`${preview}.querySelector('.file-image-badge').textContent`),'Saved offline');
  assert.equal(await evaluate(`${preview}.querySelector('a').hasAttribute('href')`),false);
  assert.equal(await evaluate(`${preview}.querySelector('a').hasAttribute('download')`),false);
  await close(evaluate);
  await click(evaluate,'unseen.svg');
  await until(()=>evaluate(`${preview}.innerText.includes('This image is not saved on your phone')`),'Offline miss was not explained');
  assert.equal(requests.filter(imageResponse).length,3);
  await call('Network.setBlockedURLs',{urls:[]});await network(call,false);
  await openChat(desktop);
  await click(evaluate,picture);
  await until(()=>desktopOpens.length===1,'Desktop did not launch the file');
  assert.equal(requests.filter(row=>row.method==='POST'&&row.url.endsWith('/api/files/open')).length,1);
  assert.equal(await evaluate(`Boolean(${preview}?.open)`),false);
});

test('IndexedDB upgrades in place and enforces a 40-image LRU with unambiguous aliases',options,async t=>{
  const {evaluate,dbName}=await fixture(t,{upgrade:true});
  const result=await evaluate(`(async()=>{
    const cache=StarportMobileOffline;
    const save=(id,refKey='ref-'+id)=>{
      const blob=new Blob([${JSON.stringify(svg(12))}.replace('width="12"','width="'+(id+1)+'"')],{type:'image/svg+xml'});
      return cache.saveImage({path:'image-'+id,name:id+'.svg',mime:blob.type,size:blob.size,etag:'tag-'+id,blob,refKey});
    };
    const counts=[];
    for(let id=0;id<45;id++){
      if(id===39)await cache.readImage('ref-0');
      await save(id);counts.push(await cache.imageCount());
    }
    const kept=Boolean(await cache.readImageByPath('image-0'));
    const evicted=await Promise.all([1,2,3,4,5].map(id=>cache.readImage('ref-'+id)));
    for(let i=0;i<17;i++)await save(44,'alias-'+i);
    await save(43,'alias-16');
    const reattached=(await cache.readImage('alias-16')).path;
    const dropped=await cache.readImage('alias-0');
    const legacy=await new Promise((resolve,reject)=>{
      const request=indexedDB.open(${JSON.stringify(dbName)});
      request.onerror=()=>reject(request.error);
      request.onsuccess=()=>{
        const db=request.result;
        const tx=db.transaction(['state','chats','outbox','images']);
        const state=tx.objectStore('state').get('legacy');
        const record=tx.objectStore('images').get('image-44');
        tx.oncomplete=()=>{resolve({value:state.result,version:db.version,refs:record.result.refs,chats:tx.objectStoreNames.contains('chats')});db.close()};
      };
    });
    return {counts,kept,evicted,reattached,dropped,legacy,count:await cache.imageCount()};
  })()`);
  assert.deepEqual(result.counts,Array.from({length:45},(_,i)=>Math.min(i+1,40)));
  assert.equal(result.kept,true);assert.deepEqual(result.evicted,Array(5).fill(null));
  assert.equal(result.reattached,'image-43');assert.equal(result.dropped,null);
  assert.equal(result.legacy.value,'keep');assert.equal(result.legacy.version,2);assert.equal(result.legacy.chats,true);
  assert.deepEqual(result.legacy.refs,Array.from({length:15},(_,i)=>'alias-'+(i+1)));
  assert.equal(result.count,40);
});

test('phone chooser and download preserve exact filenames; themes fit; 401 closes and clears the cache',options,async t=>{
  const {call,evaluate,responses,root,admin,device,dbName,selected,duplicateRef,desktopOpens}=await fixture(t);
  await click(evaluate,duplicateRef);
  await until(()=>evaluate(`Boolean(${choice})`),'Duplicate image chooser did not open');
  await evaluate(`${choice}.querySelectorAll('.file-choice-item')[1].click()`);
  await shows(evaluate,90);
  const download=new URL(await evaluate(`${preview}.querySelector('a').href`));
  assert.equal(download.origin,root);assert.equal(download.pathname,'/api/files/image');
  assert.equal(download.searchParams.get('download'),'1');assert.equal(download.searchParams.get('reference'),encodeURIComponent(selected));
  assert.equal(await evaluate(`${preview}.querySelector('a').download`),duplicate);
  assert.equal(await evaluate(`fetch(${JSON.stringify(String(download))}).then(response=>response.status)`),200);
  await until(()=>evaluate(`StarportMobileOffline.readImageByPath(${JSON.stringify(selected)}).then(Boolean)`),'Exact selected path was not saved');
  assert.equal(await evaluate(`StarportMobileOffline.readImage(StarportMobileOffline.imageRefKey(state.chat.id,${JSON.stringify(duplicateRef)}))`),null);
  await close(evaluate);
  assert.equal(await evaluate(`${preview}.querySelector('a').hasAttribute('download')`),false);
  for(const theme of ['sea','port','deep-space'])for(const language of ['zh','en']){
    await evaluate(`StarportTheme.set(${JSON.stringify(theme)}); applyLanguage(${JSON.stringify(language)})`);
    assert.equal(await evaluate('document.documentElement.dataset.theme'),theme);
    await click(evaluate,picture);await shows(evaluate,100);
    const layout=await evaluate(`(()=>{
      const dialog=${preview},box=dialog.getBoundingClientRect();
      return {fits:box.left>=0&&box.right<=innerWidth&&box.top>=0&&box.bottom<=innerHeight&&dialog.scrollWidth===dialog.clientWidth,
        text:dialog.innerText,viewport:[innerWidth,innerHeight]};
    })()`);
    assert.deepEqual(layout.viewport,[390,844]);assert.ok(layout.fits,theme+' '+language);
    if(language==='en'){assert.match(layout.text,/Save original/);assert.doesNotMatch(layout.text,/\p{Script=Han}/u);}
    else assert.match(layout.text,/保存原图/);
    await close(evaluate);
  }
  // Suppress SSE so this exercises the image request's own 401 handling.
  await click(evaluate,picture);await shows(evaluate,100);
  await evaluate(`liveSync.close(); globalThis.previewUrlRevocations=[]; const revoke=URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL=url=>{previewUrlRevocations.push(url);revoke(url)};`);
  assert.equal((await admin('devices/'+device.deviceId,'DELETE')).status,200);
  await click(evaluate,picture);
  await until(()=>evaluate(`StarportMobileOffline.revoked && !${preview}.open && !document.querySelector('#mobile-auth-banner').hidden`),'401 did not close the preview');
  await until(()=>evaluate(`indexedDB.databases().then(rows=>!rows.some(row=>row.name===${JSON.stringify(dbName)}))`),'Image database survived revocation');
  await until(()=>responses.some(row=>imageResponse(row)&&row.status===401),'Image request did not record a 401');
  assert.equal(await evaluate('previewUrlRevocations.length'),1);
  assert.equal(await evaluate('StarportMobileOffline.saveImage({path:"after-revoke",blob:new Blob(["image"])})'),false);
  assert.deepEqual(desktopOpens,[]);
});

test('closing and switching discard late responses, and gateway failures use the cached image',options,async t=>{
  const {call,evaluate}=await fixture(t);
  await tap(call,evaluate,picture,650);
  const menu='document.querySelector("#file-actions-menu:not([hidden])")';
  await until(()=>evaluate(`Boolean(${menu})`),'Long press did not open the file menu');
  assert.deepEqual(await evaluate(`Array.from(${menu}.querySelectorAll('button'),button=>button.textContent).slice(0,3)`),['Copy image','View image','Open on computer']);
  await evaluate(`void ${menu}.querySelectorAll('button')[1].click()`);await shows(evaluate,100);
  await until(()=>evaluate('StarportMobileOffline.imageCount().then(count=>count===1)'),'Image was not cached');
  await close(evaluate);
  await evaluate(`globalThis.imageFetch=fetch; globalThis.imageResponses=[];
    fetch=(url,options)=>{
      if(!url.startsWith('/api/files/image?'))return imageFetch(url,options);
      if(url.includes('unseen.svg'))return imageFetch(url,options);
      return new Promise(resolve=>imageResponses.push({resolve,signal:options.signal}));
    }`);
  await click(evaluate,picture);
  await until(()=>evaluate('imageResponses.length===1'),'Preview did not start its request');
  await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await until(()=>evaluate(`!${preview}.open && imageResponses[0].signal.aborted`),'Esc did not abort the request');
  await click(evaluate,'unseen.svg');await shows(evaluate,64);
  await evaluate('imageResponses[0].resolve(new Response(null,{status:503}))');
  await shows(evaluate,64);
  assert.equal(await evaluate('StarportMobileOffline.online'),true);
  await close(evaluate);
  await click(evaluate,picture);
  await until(()=>evaluate('imageResponses.length===2'),'Second preview did not start');
  await evaluate('imageResponses[1].resolve(new Response(null,{status:504}))');
  await shows(evaluate,100);
  assert.equal(await evaluate(`${preview}.querySelector('.file-image-badge').textContent`),'Saved offline');
  assert.equal(await evaluate('StarportMobileOffline.online'),true);
});

test('the image deadline covers response headers only and works with and without a cached image',options,async t=>{
  const {evaluate}=await fixture(t);
  await click(evaluate,picture);await shows(evaluate,100);
  await until(()=>evaluate('StarportMobileOffline.imageCount().then(count=>count===1)'),'Image was not cached');
  await close(evaluate);
  await evaluate(`{
    const realTimeout=setTimeout,realFetch=fetch;
    globalThis.imageDeadlines=[];
    globalThis.delayHeaders=true;
    // Accelerate only the preview timers while preserving the production deadlines for assertions.
    window.setTimeout=(fn,ms,...args)=>{
      if(fn.name!=='abortRequest')return realTimeout(fn,ms,...args);
      imageDeadlines.push(ms);
      return realTimeout(fn,120,...args);
    };
    window.fetch=async(url,options)=>{
      if(!url.startsWith('/api/files/image?'))return realFetch(url,options);
      const {signal}=options;
      if(delayHeaders)return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
      const body=new ReadableStream({start(controller){
        signal.addEventListener('abort',()=>controller.error(signal.reason),{once:true});
        realTimeout(()=>{
          if(signal.aborted)return;
          controller.enqueue(new TextEncoder().encode(${JSON.stringify(svg(160))}));
          controller.close();
        },350);
      }});
      return new Response(body,{headers:{'Content-Type':'image/svg+xml','X-Starport-File-Path':${JSON.stringify(encodeURIComponent(picture))},
        'X-Starport-File-Name':${JSON.stringify(picture)},ETag:'"slow-body"'}});
    };
  }`);
  await click(evaluate,picture);await shows(evaluate,100);
  assert.equal(await evaluate(`${preview}.querySelector('.file-image-badge').textContent`),'Saved offline');
  assert.equal(await evaluate('StarportMobileOffline.online'),true);
  await close(evaluate);
  await click(evaluate,'unseen.svg');
  await until(()=>evaluate(`${preview}.innerText.includes('Connection unavailable') && ${preview}.querySelector('.file-image-notice button').hidden===false`),'Uncached header timeout did not offer retry');
  await close(evaluate);
  await evaluate('delayHeaders=false');
  await click(evaluate,picture);
  await until(()=>evaluate('imageDeadlines.length===3'),'Slow image request did not start');
  await evaluate('StarportMobileOffline.connection(false)');
  await shows(evaluate,160);
  assert.equal(await evaluate(`${preview}.querySelector('.file-image-badge').textContent`),'');
  assert.equal(await evaluate('StarportMobileOffline.online'),false);
  assert.deepEqual(await evaluate('imageDeadlines'),[6000,13000,6000]);
});

test('an IndexedDB quota failure evicts the oldest half and retries the image write once',options,async t=>{
  const {evaluate}=await fixture(t,{quota:1280*1024});
  await evaluate(`(async()=>{
    const cache=StarportMobileOffline;
    globalThis.putQuotaImage=(id,kib=128)=>{
      const blob=new Blob([new Uint8Array(kib*1024)],{type:'image/svg+xml'});
      return cache.saveImage({path:'quota-'+id,name:id+'.svg',mime:blob.type,size:blob.size,etag:'tag',blob,refKey:'quota-'+id});
    };
    for(let id=0;id<8;id++)if(!await putQuotaImage(id))throw Error('Could not seed quota test');
    await cache.readImage('quota-0');
    const transaction=IDBDatabase.prototype.transaction;
    globalThis.imageAborts=[];
    IDBDatabase.prototype.transaction=function(store,mode,...args){
      const tx=transaction.call(this,store,mode,...args);
      if(store==='images')tx.addEventListener('abort',()=>imageAborts.push(tx.error?.name));
      return tx;
    };
  })()`);
  assert.equal(await evaluate('putQuotaImage(8,512)'),true);
  assert.deepEqual(await evaluate('imageAborts'),['QuotaExceededError']);
  assert.equal(await evaluate('StarportMobileOffline.imageCount()'),5);
  assert.deepEqual(await evaluate(`Promise.all(Array.from({length:9},(_,id)=>StarportMobileOffline.readImage('quota-'+id).then(Boolean)))`),
    [true,false,false,false,false,true,true,true,true]);
  assert.equal(await evaluate('putQuotaImage(9,2048)'),false);
  assert.deepEqual(await evaluate('imageAborts.slice(-2)'),['QuotaExceededError','QuotaExceededError']);
  assert.equal(await evaluate('StarportMobileOffline.imageCount()'),3);
});

test('a decoded SVG without reported intrinsic dimensions displays only its file size',options,async t=>{
  const {evaluate,imagePath}=await fixture(t);
  const content='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 24"><rect width="120" height="24"/></svg>';
  await writeFile(imagePath,content);
  // Chromium normally supplies fallback dimensions for SVG; simulate a browser reporting zero.
  await evaluate(`{
    const decode=HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode=async function(){
      await decode.call(this);
      if(this.closest('.file-image-dialog'))Object.defineProperties(this,{naturalWidth:{value:0},naturalHeight:{value:0}});
    };
  }`);
  await click(evaluate,picture);
  await until(()=>evaluate(`${preview}?.open && !${preview}.querySelector('img').hidden`),'Dimensionless SVG did not render');
  assert.equal(await evaluate(`${preview}.querySelector('.file-image-info').textContent`),Buffer.byteLength(content)+' B');
});
