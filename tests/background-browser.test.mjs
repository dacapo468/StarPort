import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {edge,startEdge} from './edge-session.mjs';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';

const source=name=>readFileSync(new URL('../src/computer-use/browser/'+name,import.meta.url),'utf8');
const id='a'.repeat(32),getURL=name=>'chrome-extension://'+id+'/'+name;
const worker={id,url:getURL('worker.js')};
const fakeTimers=()=>{
  let n=0,now=1700000000000;
  const slots=new Map();
  return {Date:{now:()=>now},performance:{now:()=>now},
    setTimeout(fn,ms){slots.set(++n,{fn,at:now+ms});return n;},
    clearTimeout(key){slots.delete(key);},
    tick(ms){now+=ms;for(const [key,{fn,at}] of slots)if(at<=now){slots.delete(key);fn();}},
  };
};
const png='AQID'.repeat(16),pngURL='data:image/png;base64,'+png;
function recorder(render=()=>pngURL){
  const timers=fakeTimers();
  let listener,hidden,settings,images=0,closed=0,stops=0;
  const outgoing=[],queue=[],sizes=[];
  const track={readyState:'live',muted:false,stop(){this.readyState='ended';stops++;}};
  const stream={getTracks:()=>[track],getVideoTracks:()=>[track]};
  let pixels;
  const context=vm.createContext({...timers,
    chrome:{runtime:{id,getURL,onMessage:{addListener(fn){listener=fn;}},
      async sendMessage(m){outgoing.push(m);}}},
    addEventListener(event,fn){if(event==='pagehide')hidden=fn;},
    navigator:{mediaDevices:{async getUserMedia(options){settings=options;return stream;}}},
    ImageCapture:class{
      constructor(t){assert.equal(t,track);}
      async grabFrame(){return {width:600,height:400,rgb:await queue.shift()||[0,0,0],close(){closed++;}};}
    },
    document:{createElement(tag){
      assert.equal(tag,'canvas');
      const c={
        getContext(){return {
          drawImage(img){pixels=img.rgb;sizes.push([c.width,c.height]);},
          getImageData(){return {data:Array(36).fill([...pixels,255]).flat()};},
        };},
        toDataURL(type){assert.equal(type,'image/png');images++;return render(timers);},
      };
      return c;
    }},
  });
  vm.runInContext(source('live.js'),context);
  const owner=randomUUID();
  const call=(op,params={},sender=worker)=>new Promise(resolve=>{
    if(!listener({owner,op,route:'tab-surface',...params},sender,resolve))resolve('ignored');
  });
  return {...timers,call,owner,track,queue,outgoing,sizes,hide:()=>hidden(),
    get data(){return {images,closed,stops,settings};},
    open:ms=>call('open',{until:timers.Date.now()+ms,w:600,h:400,stream:'approved'}),
    paint(phase,rgb,actual=rgb){queue.push(actual);return call('frame',{phase,rgb});},
  };
}
const a=[61,72,82],b=[173,184,194],clean=[150,0,44];
test('video-only share is bound to one worker and expires independently of the operator or page',async()=>{
  const v=recorder();
  assert.equal(await v.call('open',{}, {...worker,tab:{id:1}}),'ignored');
  assert.equal(await v.call('open',{}, {id,url:getURL('popup.html')}),'ignored');
  assert.equal((await v.open(900001)).error,true);
  assert.equal((await v.open(45000)).ready,true);
  assert.equal(v.data.settings.audio,false);
  assert.equal(v.data.settings.video.mandatory.chromeMediaSourceId,'approved');
  assert.equal((await v.open(10000)).error,true);
  assert.equal((await v.call('pulse',{owner:randomUUID()})).error,true);
  v.tick(22000);
  assert.equal((await v.call('pulse')).ready,true);
  v.tick(22999);assert.equal(v.data.stops,0);
  v.tick(1);assert.equal(v.data.stops,1);
  assert.equal(v.outgoing[0].op,'shareEnded');
  assert.equal((await v.call('pulse')).error,true);
  const lost=recorder();
  await lost.open(900000);lost.tick(24000);
  assert.equal(lost.data.stops,1);
  const gone=recorder();
  await gone.open(900000);gone.hide();
  assert.equal(gone.data.stops,1);
});
test('offscreen capture needs two distinct new paints and a clean third frame, with no reuse',async()=>{
  const v=recorder();await v.open(60000);
  assert.equal((await v.call('frame',{rgb:b,phase:'clean'})).error,true);
  assert.equal((await v.paint('first',a)).matched,true);
  assert.equal((await v.call('frame',{rgb:a,phase:'second'})).error,true);
  assert.equal((await v.paint('first',a)).matched,true);
  assert.equal((await v.paint('second',b)).matched,true);
  v.queue.push(b,a);
  assert.equal((await v.paint('clean',b,clean)).data,png);
  assert.equal(v.data.closed,6);
  assert.deepEqual(v.sizes,[[10,10],[10,10],[10,10],[600,400],[600,400],[600,400]]);
  assert.equal((await v.call('frame',{rgb:b,phase:'clean'})).error,true);
  await v.paint('first',a);await v.paint('second',b);
  v.queue.push(...Array(7).fill(b));
  assert.equal((await v.call('frame',{rgb:b,phase:'clean'})).error,true);
  await v.paint('first',a);v.tick(4100);
  assert.equal((await v.call('frame',{rgb:b,phase:'second'})).error,true);
  await v.paint('first',a);await v.paint('second',b);
  const cleanFrame=v.paint('clean',b,clean);
  assert.equal((await v.call('end')).closed,true);
  assert.equal((await cleanFrame).error,true);
  assert.equal(v.data.images,1);
  assert.equal(v.data.stops,1);
});

test('invalid encodings and shares ending during PNG conversion never yield pixels',async()=>{
  for(const render of [
    ()=>'data:,',()=>pngURL.replace('image/png','image/jpeg'),()=>pngURL.slice(0,-1),
    ()=>'data:image/png;base64,'+'A'.repeat(12*1024*1024+4),
    ()=>{throw Error('conversion failed');},timers=>{timers.tick(151);return pngURL;},
  ]){
    const v=recorder(render);await v.open(150);
    assert.equal((await v.paint('first',a)).matched,true);
    assert.equal((await v.paint('second',b)).matched,true);
    const result=await v.paint('clean',b,clean);
    assert.equal(result.error,true);assert.equal(result.data,undefined);
    assert.equal(v.data.images,1);assert.equal(v.data.closed,3);
    assert.equal((await v.call('frame',{phase:'clean',rgb:b})).error,true);
  }
});
test('a stalled hidden tab does not pin the proof slot or donate a late bitmap',async()=>{
  const v=recorder();await v.open(60000);
  const slow=Promise.withResolvers();
  const first=v.paint('first',a,slow.promise);
  v.tick(1151);
  assert.equal((await first).error,true);
  assert.equal((await v.call('frame',{phase:'second',rgb:b})).error,true);
  assert.equal((await v.paint('first',a)).matched,true);
  slow.resolve(a);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(v.data.closed,2);assert.equal(v.data.images,0);
  assert.equal((await v.paint('second',b)).matched,true);
  assert.equal((await v.paint('clean',b,clean)).data,png);
  assert.equal(v.data.closed,4);assert.equal(v.data.images,1);
});
test('unsettled native requests are bounded and a late clean frame is discarded',async()=>{
  const v=recorder();await v.open(60000);
  await v.paint('first',a);await v.paint('second',b);
  const slow=Promise.withResolvers(),stuck=Promise.withResolvers();
  const cleanFrame=v.paint('clean',b,slow.promise);
  v.tick(1200);assert.equal((await cleanFrame).error,true);
  const next=v.paint('first',a,stuck.promise);
  v.tick(1200);assert.equal((await next).error,true);
  assert.equal((await v.paint('first',b)).error,true);
  assert.equal(v.queue.length,1);
  await v.call('end');slow.resolve(clean);stuck.resolve(a);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(v.data.images,0);assert.equal(v.data.closed,4);assert.equal(v.data.stops,1);
});

function navigation(options={}){
  const listeners={},tabs={},webNavigation={},runtime={},dbg={};
  for(const [api,names] of [
    [tabs,'onUpdated onActivated onRemoved onDetached onReplaced'],
    [webNavigation,'onBeforeNavigate onCommitted onHistoryStateUpdated onReferenceFragmentUpdated onErrorOccurred'],
    [runtime,'onMessage'],[dbg,'onDetach'],
  ])for(const name of names.split(' ')){
    listeners[name]=[];
    api[name]={addListener(fn){listeners[name].push(fn);}};
  }
  const origin='https://portal.example',url=origin+'/account';
  const tab={windowId:81,id:42,active:true,status:'complete',url};
  const frame={tabId:42,frameId:0,documentId:'doc1',documentLifecycle:'active',url};
  const state={id:42,windowId:81,doc:'doc1',origin,url,sameOrigin:true,revision:0,
    view:{snapshot:'old'},until:Date.now()+100000,token:'test',...options};
  let captures=0;
  const win={state:'normal'};
  Object.assign(tabs,{async get(){return tab;},async query(){return [tab];}});
  Object.assign(webNavigation,{async getFrame(){return frame;}});
  Object.assign(runtime,{id,getURL});
  const context=vm.createContext({...fakeTimers(),URL,AbortSignal,crypto:globalThis.crypto,
    async fetch(){return {ok:true,async json(){return {ready:false};}};},
    importScripts(){},pageOperation(){},chrome:{runtime,tabs,webNavigation,debugger:dbg,
      tabCapture:{async getMediaStreamId(){captures++;}},
      windows:{async get(){return win;}},action:{async setBadgeText(){}},scripting:{async executeScript(){return [];}}},
    state,
  });
  vm.runInContext(source('worker.js')+'\n'+source('share.js')+'\ncurrent=state;',context);
  const run=script=>vm.runInContext(script,context);
  return {state,tab,frame,win,run,
    get captures(){return captures;},get connected(){return !!run('current');},
    fire(name,...params){for(const fn of listeners[name])fn(...params);},
    navigate(name,params={}){this.fire(name,{...frame,...params});},
  };
}
test('frame access invalidates the view on loading but never extends the main document grant',async()=>{
  const options={sameOrigin:false,frames:true};
  const ok=navigation(options);
  ok.fire('onUpdated',42,{status:'loading'});
  assert.equal(ok.state.view,null);
  assert.equal(ok.state.revision,1);
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(ok.connected);
  ok.navigate('onBeforeNavigate',{frameId:3,url:'https://other.example/'});
  assert.ok(ok.connected);
  ok.navigate('onBeforeNavigate');
  assert.equal(ok.connected,false);
  for(const reason of ['doc','url','pending','pressing','opening','frozen','unpaired']){
    const x=navigation({...options,frames:reason!=='unpaired'});
    if(reason==='doc')x.frame.documentId='replacement';
    if(reason==='pending')x.tab.pendingUrl=x.tab.url;
    if(reason==='pressing')x.state.pressing=true;
    if(reason==='opening')x.state.live={opening:true};
    x.fire('onUpdated',42,{status:'loading',frozen:reason==='frozen',...reason==='url'?{url:x.tab.url+'/other'}:{}});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(x.connected,false,reason);
  }
});
test('a web grant defaults to one document, optional navigation never spans origins or credentials',()=>{
  for(const event of ['onBeforeNavigate','onCommitted','onHistoryStateUpdated','onReferenceFragmentUpdated']){
    const one=navigation({sameOrigin:false});
    one.navigate(event);assert.equal(one.connected,false);
    for(const url of ['https://portal.example:8443/x','http://portal.example/x','https://sub.portal.example/x',
      'https://user@portal.example/x','https://portal.example.eu/x','file:///C:/x','blob:https://portal.example/x','about:blank']){
      const test=navigation();
      test.navigate(event,{url});assert.equal(test.connected,false,url);
    }
  }
  for(const props of [{pressing:true},{live:{opening:true}},{token:null}]){
    const test=navigation(props);test.navigate('onBeforeNavigate');assert.equal(test.connected,false);
  }
  const attempt=navigation();attempt.navigate('onHistoryStateUpdated',{documentId:'other'});
  assert.equal(attempt.connected,false);
  const expired=navigation();expired.navigate('onCommitted',{documentLifecycle:'cached'});
  assert.equal(expired.connected,false);
});
test('same-origin changes discard old references including history, reload, frozen BFCache and tab swaps',async()=>{
  const t=navigation({running:0});
  t.navigate('onBeforeNavigate',{tabId:77});t.navigate('onCommitted',{frameId:1});
  assert.ok(t.state.view);
  t.navigate('onHistoryStateUpdated',{url:t.tab.url+'?a=2'});
  assert.equal(t.state.view,null);assert.throws(()=>t.run('stable(current)'),/web_view_changed/);
  t.state.running=undefined;
  t.navigate('onBeforeNavigate',{url:t.tab.url+'/next'});
  assert.throws(()=>t.run('stable(current)'),/web_view_changed/);
  t.frame.url=t.tab.url+='/next';t.frame.documentId='doc2';
  t.navigate('onCommitted');assert.equal(t.state.doc,'doc2');
  await t.run('verify(current)');
  t.fire('onUpdated',42,{frozen:true});
  await new Promise(setImmediate);
  assert.ok(t.connected);
  t.tab.frozen=true;
  t.fire('onUpdated',42,{frozen:true});
  await new Promise(setImmediate);assert.equal(t.connected,false);
  const detached=navigation();detached.fire('onDetached',42);assert.equal(detached.connected,false);
  const swapped=navigation();swapped.fire('onReplaced',44,42);assert.equal(swapped.connected,false);
});
test('background screen sharing cannot start on a minimized, inactive or unauthorized tab',async()=>{
  const t=navigation({canShare:true,background:true});
  t.win.state='minimized';
  await assert.rejects(t.run('enableShare(current)'),/live_visible/);
  t.win.state='normal';t.tab.active=false;
  await assert.rejects(t.run('enableShare(current)'),/live_visible/);
  t.tab.active=true;
  await assert.rejects(t.run('enableShare(current)'),/live_grant/);
  assert.equal(t.captures,0);
});

test('plain editor ranges follow visible line breaks, reject stale nodes and never search private values', {
  skip:!existsSync(edge),timeout:60000
},async t=>{
  const folder=await mkdtemp(join(tmpdir(),'starport-edit-'));
  let browser;
  t.after(async()=>{
    try{await browser?.close();}
    finally{await rm(folder,{recursive:true,force:true,maxRetries:8,retryDelay:200});}
  });
  browser=await startEdge(folder);
  const {evaluate,call}=browser;
  await browser.viewport(980,770);
  const html='<style>div{min-height:18px}#fake::before{content:"NEW "}#hide div{display:none}</style>'+
    Array.from({length:4},(_,i)=>'<input aria-label="Row '+i+'" value="early-'+i+'">').join('')+
    '<section><div><div id="flow" aria-label="多段" contenteditable><div>开头📎</div><div>下一段内容</div><div>第三行</div></div></div></section>'+
    '<label>备注<textarea>private-initial</textarea></label>'+
    '<div id="fake" contenteditable>private-generated</div>'+
    '<div id="hide" contenteditable>private-visible<div>private-hidden</div></div>'+
    '<div id="rich" contenteditable><b>private-format</b><a href="#">private-link</a></div>'+
    '<div aria-label="验证码" contenteditable>private-mask</div>'+
    '<div style="opacity:0"><input value="private-wrapper"></div>';
  await evaluate('document.body.innerHTML='+JSON.stringify(html));
  await evaluate(source('page.js')+'\n globalThis.run=(op,args)=>pageOperation(location.href,op,args); true');
  const run=(op,args)=>evaluate('run('+JSON.stringify(op)+','+JSON.stringify(args)+')');
  const inspect=args=>run('inspect',{scanMore:true,textRange:true,allowEdit:true,...args});
  const blind=await inspect({});
  assert.doesNotMatch(JSON.stringify(blind),/开头|下一段|第三行|private-|early-/);
  const all=await inspect({allowRead:true});
  assert.deepEqual(all.items.filter(v=>v.text!==undefined).map(v=>v.text),['early-0','early-1','early-2','early-3']);
  const find=async(caption='',offset=4)=>inspect({allowRead:true,fieldPage:{role:'Edit',caption,offset,limit:1}});
  const expected='开头📎\n下一段内容\n第三行',piece='内容\n第三';
  for(const list of [await find(),await find('多段',0)]){
    assert.deepEqual(list.items.filter(v=>v.text!==undefined).map(v=>v.text),[expected]);
    assert.doesNotMatch(JSON.stringify(list),/private-|early-/);
    for(const label of ['fake','hide','rich','验证码']){
      const field=list.items.find(v=>v.label===label);
      assert(field&&!field.editable&&!field.keys&&!field.textRange);
    }
  }
  const later=await find('备注',0);
  assert.equal(later.items.find(v=>v.label==='备注').text,'private-initial');
  const pick=async()=>{
    const {snapshot,items}=await find();
    const field=items.find(v=>v.label==='多段');
    assert(field.editable&&field.textRange);
    return {snapshot,key:field.key};
  };
  const item=await pick(),span={...item,expected,piece};
  assert.deepEqual(await run('textRange',span),{confirmed:true});
  assert.equal(await evaluate('getSelection().toString()'),piece);
  assert.deepEqual(await run('selectedText',span),{confirmed:true});
  assert.equal((await run('textRange',{...span,expected:'旧值'})).error,'text_changed');
  const start=expected.indexOf(piece);
  const patch={...item,write:true,expected,mode:'patch',start,end:start+piece.length,length:2};
  for(const op of ['focus','focused','ready'])assert.equal((await run(op,patch)).error,undefined);
  await call('Input.insertText',{text:'已改'});
  const result=expected.replace(piece,'已改');
  assert.deepEqual(await run('written',{...item,value:result}),{confirmed:true});
  const fresh=await pick();
  await evaluate('const host=document.getElementById("flow");host.innerHTML=host.innerHTML;true');
  assert.equal((await run('textRange',{...fresh,expected:result,piece:'已改'})).error,'control_changed');
  assert.equal((await run('keyfocus',{...fresh,pressKey:'End'})).error,'control_changed');
  assert.equal((await run('focus',{...fresh,write:true,mode:'replace',expected:result})).error,'control_changed');
  assert.equal(await evaluate('host.innerText'),result);
});

test('open web components resolve their own labels and cannot reuse a moved field or expose a sensitive value', {
  skip:!existsSync(edge),timeout:60000
},async t=>{
  const folder=await mkdtemp(join(tmpdir(),'starport-components-'));
  let browser;
  t.after(async()=>{
    try{await browser?.close();}
    finally{await rm(folder,{recursive:true,force:true,maxRetries:8,retryDelay:200});}
  });
  browser=await startEdge(folder);
  const {evaluate}=browser;
  await browser.viewport(980,770);
  const page='<span id="caption">Wrong outside text</span><app-box></app-box>'+
    '<label id="normal">备注</label><input aria-labelledby="normal" value="notes">'+
    '<div aria-label="验证码"><input value="private-wrapper"></div>'+
    '<span hidden id="h">private-invisible</span><input aria-labelledby="h" value="private-hide">'+
    '<textarea id="src" disabled>private-editor</textarea><input aria-labelledby="src" value="private-masked">';
  await evaluate('document.body.innerHTML='+JSON.stringify(page));
  await evaluate(`
    const outer=document.querySelector('app-box').attachShadow({mode:'open'});
    outer.innerHTML='<div><project-code></project-code><x-group aria-label="Project search"></x-group></div>'+
      '<div><x-private aria-label="验证码"></x-private><x-code></x-code><x-closed></x-closed></div>'+
      '<x-row><button slot="save">Save</button></x-row>'+
      '<x-pane aria-label="Results" style="overflow:auto;display:block;height:96px"></x-pane>';
    const attach=(tag,mode='open')=>outer.querySelector(tag).attachShadow({mode});
    const field=attach('project-code');
    field.innerHTML='<span id="block">Project</span> <b id="caption">code</b>'+
      '<input aria-label="fallback" aria-labelledby="block caption" value="4258">';
    const query=attach('x-group');
    query.innerHTML='<input type="search" value="morning">';
    attach('x-private').innerHTML='<input aria-label="Value" value="private-outer">';
    attach('x-code').innerHTML='<span id="marker">一次性 密码</span><input aria-labelledby="marker" value="private-linked">';
    attach('x-closed','closed').innerHTML='<button>private-closed</button>';
    const slot=attach('x-row');
    slot.innerHTML='<slot name="save"></slot>';
    attach('x-pane').innerHTML='<div style="height:640px">Rows</div>';
    true`);
  await evaluate(source('page.js')+'\n globalThis.run=(op,args)=>pageOperation(location.href,op,args); true');
  const run=(op,args)=>evaluate('run('+JSON.stringify(op)+','+JSON.stringify(args)+')');
  const inspect=allowRead=>run('inspect',{allowRead,allowEdit:true,scanMore:true,scrollMetrics:true,textRange:true});
  assert.doesNotMatch(JSON.stringify(await inspect(false)),/private-|4258|morning/);
  const {items,snapshot}=await inspect(true);
  assert.doesNotMatch(JSON.stringify(items),/private-|Wrong outside text/);
  const get=label=>items.find(c=>c.label===label);
  assert.equal(get('Project code').text,'4258');
  assert.equal(get('Project search').text,'morning');
  assert.deepEqual(get('Results').scrollDirections,['down']);
  assert.deepEqual(items.filter(v=>v.editable).map(v=>v.label),['备注','Project code','Project search']);
  const ref={snapshot,key:get('Project code').key,write:true,mode:'replace',expected:'4258',length:3};
  await evaluate('field.getElementById("caption").textContent="name"');
  assert.equal((await run('focus',ref)).error,'web_view_changed');
  await evaluate('field.getElementById("caption").textContent="code"');
  await evaluate('const a=field.getElementById("caption");a.replaceWith(a.cloneNode(true));true');
  assert.equal((await run('focus',ref)).error,'web_view_changed');
  const button=get('Save');
  await evaluate('const b=slot.querySelector("slot");b.replaceWith(b.cloneNode(true));true');
  assert.equal((await run('click',{snapshot,key:button.key})).error,'web_view_changed');
  const renewed=await inspect(true);
  const search=renewed.items.find(v=>v.label==='Project search');
  await evaluate('outer.querySelector("x-group").setAttribute("aria-label","Access token");true');
  assert.equal((await run('keyfocus',{snapshot:renewed.snapshot,key:search.key,pressKey:'End'})).error,'web_view_changed');
  assert.doesNotMatch(JSON.stringify(await inspect(true)),/private-|morning/);
  assert.equal(await evaluate('field.querySelector("input").value'),'4258');
});

test('deeper frames need both grants and a hit through every unchanged same-origin document', {
  skip:!existsSync(edge),timeout:60000
},async t=>{
  const {createServer}=await import('node:http');
  const server=createServer((req,res)=>{
    const depth=Number(req.url.slice(1));
    if(!Number.isInteger(depth)||depth<0||depth>5){res.writeHead(404).end();return;}
    res.setHeader('Content-Type','text/html;charset=utf-8');
    res.end('<!doctype html><style>body{margin:5px}iframe{border:3px solid #888}</style>'+
      '<input placeholder="level '+depth+'" value="field-'+depth+'"><br>'+
      (depth<5?'<iframe src="/'+(depth+1)+'" title="region" width="'+(800-depth*30)+'" height="'+(560-depth*55)+'"></iframe>':''));
  });
  const folder=await mkdtemp(join(tmpdir(),'starport-frames-'));
  let browser;
  t.after(async()=>{
    try{await browser?.close();}
    finally{
      server.close();server.closeAllConnections();
      await rm(folder,{recursive:true,force:true,maxRetries:8,retryDelay:200});
    }
  });
  await new Promise((resolve,reject)=>server.on('error',reject).listen(0,'127.0.0.1',resolve));
  browser=await startEdge(folder);
  const {evaluate}=browser;
  await browser.viewport(980,770);
  const url='http://127.0.0.1:'+server.address().port+'/0';
  await browser.call('Page.navigate',{url});
  await browser.wait('location.href==='+JSON.stringify(url)+'&&document.readyState==="complete"&&!!window.frames[0]?.frames[0]?.frames[0]?.frames[0]?.frames[0]?.document.querySelector("input")');
  await evaluate(source('page.js')+'\n globalThis.run=(op,args)=>pageOperation(location.href,op,args);true');
  const run=(op,args)=>evaluate('run('+JSON.stringify(op)+','+JSON.stringify(args)+')');
  const inspect=(frames,nested)=>run('inspect',{frames,nested,allowRead:true,allowEdit:true});
  const labels=view=>view.items.filter(it=>it.role==='Edit').map(it=>it.label);
  const all=[0,1,2,3,4].map(n=>'level '+n);
  assert.deepEqual(labels(await inspect(false,true)),all.slice(0,1));
  assert.deepEqual(labels(await inspect(true,false)),all.slice(0,2));
  async function target(){
    const view=await inspect(true,true);
    assert.deepEqual(labels(view),all);
    const it=view.items.find(it=>it.label==='level 4');
    assert.equal(it.frame,4);
    assert.doesNotMatch(JSON.stringify(view),/field-5/);
    const ref={snapshot:view.snapshot,key:it.key};
    const result=await run('click',ref);
    assert.ok(result.x>0&&result.y>0);
    return ref;
  }
  const ref=await target();
  await evaluate(`
    const middle=window.frames[0].frames[0].document, overlay=middle.createElement('div');
    overlay.style.cssText='position:fixed;inset:0;background:#fff;z-index:5';
    middle.body.appendChild(overlay); true`);
  assert.equal((await run('click',ref)).error,'web_view_changed');
  assert.deepEqual(labels(await inspect(true,true)),all.slice(0,2));
  await evaluate('overlay.remove();true');
  const again=await target();
  await evaluate('middle.querySelector("iframe").setAttribute("aria-label","Changed");true');
  assert.equal((await run('click',again)).error,'web_view_changed');
  await evaluate('middle.querySelector("iframe").style.transform="scale(0.9)";true');
  assert.deepEqual(labels(await inspect(true,true)),all.slice(0,3));
  await evaluate('middle.querySelector("iframe").style.transform="none";middle.querySelector("iframe").title="验证码";true');
  assert.deepEqual(labels(await inspect(true,true)),all.slice(0,3));
  await evaluate(`
    middle.querySelector('iframe').title='allowed';
    const doc=middle.defaultView.frames[0].frames[0].document;
    const log=doc.createElement('textarea');
    log.rows=2;log.value='log '.repeat(1000);
    doc.body.insertBefore(log,doc.body.firstChild);
    true`);
  const opt={frames:true,nested:true,allowRead:true,scanMore:true,pageRead:true,scrollMetrics:true};
  const before=await run('inspect',opt);
  const line=before.items.find(i=>i.frame===4&&i.canPage);
  assert.ok(line);
  const fieldPage={webSnapshot:before.snapshot,readKey:line.key};
  await evaluate('middle.querySelector("iframe").setAttribute("aria-label","Another form");true');
  const next=await run('inspect',{...opt,fieldPage});
  assert.ok(!next.items.some(i=>i.key===line.key||i.pageValue));
});

test('flat HTML and ARIA row previews bind visible headings, text and identity without exposing sibling editors', {
  skip:!existsSync(edge),timeout:60000
},async t=>{
  const folder=await mkdtemp(join(tmpdir(),'starport-row-context-'));
  let browser;
  t.after(async()=>{
    try{await browser?.close();}
    finally{await rm(folder,{recursive:true,force:true,maxRetries:8,retryDelay:200});}
  });
  browser=await startEdge(folder);
  const {evaluate}=browser;
  await browser.viewport(990,762);
  const page='<style>td,th{padding:8px} [role=row]{display:flex}[role=row]>div{width:140px;height:40px}</style>'+
    '<table><thead><tr><th>单号</th><th>说明</th><th>操作</th></tr></thead><tbody>'+
    '<tr data-id="one"><td><em>A-01</em></td><td><input aria-label="说明" value="sibling"></td><td><button>详情</button></td></tr>'+
    '<tr><td>A-02</td><td>合格</td><td><button>详情</button></td></tr></tbody></table>'+
    '<div role="grid"><div role="row"><div role="columnheader">地点</div><div role="columnheader">操作</div></div>'+
    '<div role="row"><div role="gridcell">北区</div><div role="gridcell"><a href="https://example.invalid/a">详情</a></div></div></div>';
  const reset=()=>evaluate('document.body.innerHTML='+JSON.stringify(page)+';true');
  await reset();
  await evaluate(source('page.js')+'\n globalThis.run=(op,args)=>pageOperation(location.href,op,args); true');
  const run=(op,args)=>evaluate('run('+JSON.stringify(op)+','+JSON.stringify(args)+')');
  const inspect=(allowRead=true,page)=>run('inspect',{tableRows:true,allowRead,scanMore:true,fieldPage:page});
  assert.doesNotMatch(JSON.stringify(await inspect(false)),/rowContext|A-01|北区|sibling/);
  const initial=await inspect(true,{role:'Row',offset:1,limit:1});
  assert.equal(initial.items.length,3);
  assert.ok(!initial.items[0].rowContext&&!initial.items[2].rowContext);
  assert.deepEqual(initial.items[1].rowContext,{headings:['单号','说明','操作'],values:['A-02','合格',null],table:1});
  for(const mutate of [
    'r.cells[0].querySelector("em").textContent="A-08"',
    'r.dataset.id="two"',
    'r.cells[0].replaceWith(r.cells[0].cloneNode(true))',
    'r.cells[0].style.webkitTextFillColor="transparent"',
    'r.cells[0].style.opacity=".02"',
    'r.cells[0].hidden=true',
    'r.cells[1].querySelector("input").type="password"',
    'r.cells[1].setAttribute("aria-colindex","7")',
    'document.querySelector("thead").setAttribute("aria-hidden","true")',
    'document.querySelector("th").textContent="校验码"',
    'document.querySelector("th").colSpan=2'
  ]){
    await reset();
    const {items,snapshot}=await inspect(true,{role:'Button',offset:0,limit:1});
    const [first,second]=items.filter(x=>x.role==='Button');
    assert.deepEqual(first.rowContext,{table:1,column:3,headings:['单号','说明','操作'],values:['A-01',null,null]});
    assert.doesNotMatch(JSON.stringify(items),/sibling/);
    assert.equal(second.rowContext,undefined);
    await evaluate('{const r=document.querySelector("tbody tr");'+mutate+';}true');
    assert.equal((await run('click',{key:first.key,snapshot})).error,'web_view_changed',mutate);
  }
  await reset();
  const frame=await inspect(),link=frame.items.find(x=>x.role==='Hyperlink');
  assert.deepEqual(link.rowContext,{table:2,column:2,headings:['地点','操作'],values:['北区','详情']});
  await evaluate('document.querySelector("a").href="https://example.invalid/b";true');
  assert.equal((await run('click',{key:link.key,snapshot:frame.snapshot})).error,'web_view_changed');
});

test('paragraph patches preserve the inline mark extent and never act on editor buffers, stale markup or arbitrary HTML', {
  skip:!existsSync(edge),timeout:60000
},async t=>{
  const folder=await mkdtemp(join(tmpdir(),'starport-inline-'));
  let browser;
  t.after(async()=>{
    try{await browser?.close();}
    finally{await rm(folder,{recursive:true,force:true,maxRetries:8,retryDelay:200});}
  });
  browser=await startEdge(folder);
  const {evaluate,call}=browser;
  await browser.viewport(980,790);
  const html='<style>div{min-height:20px}p{margin:0}#fake span:after{content:"NEW"}</style>'+
    '<div id="body" contenteditable><p dir="auto"><span data-lexical-text="true">星港🐳 A </span><strong>核对甲</strong>，保留末尾</p></div>'+
    '<div id="bar" contenteditable><p><br class="ProseMirror-trailingBreak"></p></div>'+
    '<div id="fake" contenteditable><p><span>private-generated</span></p></div>'+
    '<div id="mask" contenteditable><p><span aria-hidden="true">private-hidden</span></p></div>'+
    '<div id="url" contenteditable><p><a href="/">private-link</a></p></div>'+
    '<div id="mixed" contenteditable><b>private-bold</b>abc</div>'+
    '<div id="bad" contenteditable><p><strong contenteditable=false>private-widget</strong></p></div>'+
    '<div id="formula" contenteditable><p><span style="display:none">private-formula</span></p></div>'+
    '<div id="cm" contenteditable class="cm-content"><p>private-editor</p></div>'+
    '<textarea class="inputarea" id="imo">private-preview</textarea>';
  await evaluate('document.body.innerHTML='+JSON.stringify(html));
  await evaluate(source('page.js')+'\n globalThis.run=(op,args)=>pageOperation(location.href,op,args); true');
  const run=(op,args)=>evaluate('run('+JSON.stringify(op)+','+JSON.stringify(args)+')');
  const inspect=args=>run('inspect',{scanMore:true,textRange:true,inlineText:true,allowEdit:true,scrollMetrics:true,pageRead:true,allowRead:true,...args});
  const expected='星港🐳 A 核对甲，保留末尾',start=expected.indexOf('核');
  for(const args of [{allowRead:false},{inlineText:false},{allowEdit:false},{}]){
    const {items}=await inspect(args);
    const v=items.find(x=>x.label==='body');
    assert.equal(v.editable,!(args.inlineText===false||args.allowEdit===false||args.allowRead===false));
    assert.equal(v.patchOnly,v.editable?true:undefined);
    assert.equal(v.text,args.allowRead===false||args.inlineText===false?undefined:expected);
    assert.doesNotMatch(JSON.stringify(items),/private-/);
    for(const label of ['mask','fake','url','mixed','bad','formula','cm','imo']){
      const e=items.find(x=>x.label===label);
      assert.ok(e&&!e.editable&&!e.textRange&&!e.keys&&!e.canPage&&!e.patchOnly,label);
    }
  }
  const pick=async()=>{
    const {snapshot,items}=await inspect({});
    const key=items.find(v=>v.label==='body').key;
    return {snapshot,key,write:true,expected,mode:'patch',start,end:start+3,length:expected.length+2,multilinePatch:false};
  };
  let patch=await pick();
  for(const options of [{mode:'replace'},{mode:'append'},{start:start-1},{multilinePatch:true}]){
    assert.equal((await run('focus',{...patch,...options})).error,'invalid_write');
  }
  await evaluate('document.querySelector("#body p").dir="rtl";true');
  assert.equal((await run('focus',patch)).error,'control_changed');
  await evaluate('document.querySelector("#body p").dir="auto";true');
  patch=await pick();
  for(const op of ['focus','focused','ready'])assert.equal((await run(op,patch)).error,undefined);
  const text='K-035',value=expected.replace('核对甲',text);
  await call('Input.insertText',{text});
  const check=()=>run('written',{snapshot:patch.snapshot,key:patch.key,value});
  assert.deepEqual(await check(),{confirmed:true});
  assert.equal(await evaluate('document.querySelector("#body strong").textContent'),text);
  await evaluate('const s=document.querySelector("#body strong");s.replaceWith(s.textContent);true');
  assert.deepEqual(await check(),{confirmed:false});
  assert.equal(await evaluate('document.getElementById("body").innerText'),value);
});
