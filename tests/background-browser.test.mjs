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
  const outgoing=[],queue=[],sizes=[],bitmap={width:600,height:400},viewport={w:600,h:400};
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
      async grabFrame(){return {...bitmap,rgb:await queue.shift()||[0,0,0],close(){closed++;}};}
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
    if(!listener({owner,op,route:'tab-surface',viewport:{...viewport},...params},sender,resolve))resolve('ignored');
  });
  return {...timers,call,owner,track,queue,outgoing,sizes,viewport,bitmap,hide:()=>hidden(),
    get data(){return {images,closed,stops,settings};},
    open:ms=>call('open',{until:timers.Date.now()+ms,w:600,h:400,stream:'approved'}),
    paint(phase,rgb,actual=rgb){queue.push(actual);return call('frame',{phase,rgb});},
  };
}
const a=[61,72,82],b=[173,184,194],clean=[150,0,44];
test('4K oversized PNG retries once from the exact proven clean canvas, without a new frame',async()=>{
  for(const fits of [true,false]){
    let encodes=0;
    const large='data:image/png;base64,'+'x'.repeat(12*1024*1024+4);
    const v=recorder(()=>++encodes===2&&fits?pngURL:large);
    const w=3840,h=2160;
    Object.assign(v.bitmap,{width:w,height:h});
    Object.assign(v.viewport,{w,h});
    await v.call('open',{until:v.Date.now()+60000,w,h,stream:'approved'});
    assert.equal((await v.paint('first',a)).matched,true);
    assert.equal((await v.paint('second',b)).matched,true);
    const captured=await v.paint('clean',b,clean);
    assert.equal(fits?captured.data:captured.error,fits?png:true);
    assert.equal(v.data.closed,3);
    assert.equal(encodes,2);
    assert.deepEqual(v.sizes.slice(0,3),[[10,10],[10,10],[3840,2160]]);
    const [width,height]=v.sizes.at(-1);
    assert.ok(width*height<=2103000&&Math.abs(width/height-16/9)<0.002);
    await v.call('end');
  }
});
test('hidden capture follows a resize within its initial limits and binds all three frames to one geometry',async()=>{
  const v=recorder();await v.open(60000);
  const constraints=v.data.settings.video.mandatory;
  assert.deepEqual([constraints.minWidth,constraints.maxWidth,constraints.minHeight,constraints.maxHeight],
    [96,600,96,400]);
  Object.assign(v.viewport,{w:1200,h:700});
  v.bitmap.height=350;
  assert.equal((await v.paint('first',a)).matched,true);
  assert.equal((await v.paint('second',b)).matched,true);
  assert.equal((await v.paint('clean',b,clean)).data,png);
  assert.deepEqual(v.sizes.at(-1),[600,350]);
  await v.paint('first',a);
  v.viewport.w+=1;
  assert.equal((await v.call('frame',{phase:'second',rgb:b})).error,true);
  v.viewport.w-=1;
  await v.paint('first',a);await v.paint('second',b);
  v.bitmap.height+=2;
  assert.equal((await v.paint('clean',b,clean)).error,true);
  v.bitmap.height=400;
  assert.equal((await v.paint('first',a)).error,true);
  Object.assign(v.bitmap,{width:1200,height:700});
  assert.equal((await v.paint('first',a)).error,true);
  assert.equal(v.data.images,1);
  await v.call('end');
});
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
test('tab capture accounts for CSS zoom without accepting a changed viewport or pinch zoom',()=>{
  const t=navigation();
  const size=(w,h,z,tab={width:1044,height:649},scale=1)=>t.run(
    'surfaceSize('+JSON.stringify({w,h,scale})+','+z+','+JSON.stringify(tab)+')');
  for(const [w,h,z] of [[4176,2596,.25],[835,519,1.25],[696,433,1.5],[208,129,5]]){
    assert.deepEqual({...size(w,h,z)},{w:1044,h:649});
  }
  assert.deepEqual({...size(1200,900,.75,{})},{w:900,h:675});
  assert.equal(size(696,433,1.5,undefined,1.1),undefined);
  assert.equal(size(1044,649,1,{width:1144,height:649}),undefined);
  assert.equal(size(120,75,1,{}),undefined);
  assert.equal(size(1000,640,5.1,{}),undefined);
  assert.equal(size(20000,12000,1,{}),undefined);
});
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
  browser=await startEdge(folder,{sandbox:true});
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
  const prior=await evaluate('getSelection().toString()');
  assert.deepEqual(await run('copyText',span),{confirmed:true});
  assert.equal(await evaluate('getSelection().toString()'),prior);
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
  browser=await startEdge(folder,{sandbox:true});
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
  browser=await startEdge(folder,{sandbox:true});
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
  browser=await startEdge(folder,{sandbox:true});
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
  browser=await startEdge(folder,{sandbox:true});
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

async function browserFixture(options={}){
  const env=navigation({background:true,attached:true,browserTools:true,manageWindow:true,allowClose:true,closeWindow:true,...options});
  Object.assign(env.win,{focused:false,width:980,height:700,type:'normal'});
  const calls=[];
  let zoom=1,scope='per-origin';
  const chrome=env.run('chrome');
  chrome.debugger.sendCommand=async({tabId},method,params)=>{
    assert.equal(tabId,42);
    if(method==='Runtime.evaluate'){
      assert.equal(params.expression,'window');assert.equal(params.throwOnSideEffect,true);
      return {result:{objectId:'window'}};
    }
    if(method==='DOMDebugger.getEventListeners')return {listeners:env.win.listeners??[]};
    assert.equal(method,'Runtime.releaseObjectGroup');
  };
  chrome.scripting.executeScript=async()=>[{documentId:'doc1',result:{valid:true}}];
  Object.assign(chrome.tabs,{
    getZoom:async()=>zoom,
    getZoomSettings:async()=>({mode:'automatic',scope}),
    async setZoomSettings(id,settings){calls.push([id,settings.scope]);scope=settings.scope;},
    async setZoom(id,value){calls.push([id,value]);zoom=value;},
    async remove(id){calls.push(['removed',id]);env.fire('onRemoved',id,{isWindowClosing:false});},
  });
  const post=async(url,params)=>{
    const path=new URL(url).pathname;
    if(path!=='/check')calls.push([path,JSON.parse(params.body)]);
    return {ok:true,async json(){return {allowed:true,applied:true};}};
  };
  env.state.endpoint='http://localhost:44678';
  env.run('globalThis').fetch=post;
  const inspect=async()=>{env.state.view={snapshot:'test',browser:await env.run('browserState(state)')};};
  const send=async(action,extra={})=>{
    const task=JSON.stringify({op:'browser',snapshot:'test',action,...extra});
    const result=env.run("execute(state,'task',"+task+")");
    result.catch(()=>{});
    for(let j=0;j<9;j++){await new Promise(resolve=>setImmediate(resolve));env.run('tick(100)');}
    return result;
  };
  await inspect();
  return {...env,calls,send,inspect,chrome};
}

test('leaving browser fullscreen rechecks the minimized Edge window and never activates either browser',async()=>{
  for(const family of ['Chrome','Edge']){
    const f=await browserFixture({family});
    f.win.state='fullscreen';
    await f.inspect();
    const events=[];
    f.run('globalThis').fetch=async(url,{body})=>{
      const path=new URL(url).pathname;
      events.push(path);
      if(path==='/window'){
        assert.equal(family,'Edge');
        assert.equal(f.win.state,'fullscreen');
        assert.deepEqual(JSON.parse(body),{id:'task',state:'fullscreen',w:980,h:700});
        f.win.state='minimized';
      }else assert.equal(path,'/check');
      return {ok:true,json:async()=>({allowed:true,applied:true})};
    };
    f.chrome.windows.update=async(id,opts)=>{
      assert.equal(id,81);
      assert.equal(f.win.state,family==='Edge'?'minimized':'fullscreen');
      assert.deepEqual({...opts},family==='Edge'?{state:'normal',focused:false}:{state:'normal'});
      events.push('restore');
      f.win.state='normal';
    };
    assert.equal((await f.send('restore')).browser.windowState,'normal');
    assert.deepEqual(events,family==='Edge'?['/check','/window','/check','/check','restore']:['/check','restore']);
    await assert.rejects(f.send('restore'),/web_view_changed/);
  }
});

test('native focus verdict must be explicit, paired and current before the extension delivers input',async()=>{
  for(const verdict of ['foreground','unknown','inactive_desktop','background','switched','resized','reactivated']){
    const f=await browserFixture({jobId:'task'});
    f.state.focusCheck=true;f.state.delivering=true;f.win.focused=verdict!=='reactivated';
    f.chrome.windows.get=async()=>({...f.win});
    f.run('globalThis').fetch=async(url,{body})=>{
      assert.equal(new URL(url).pathname,'/focus');
      assert.deepEqual(JSON.parse(body),{id:'task',state:'normal',w:980,h:700});
      if(verdict==='switched')f.tab.active=false;
      if(verdict==='resized')f.win.width++;
      if(verdict==='reactivated')f.win.focused=true;
      return {ok:true,json:async()=>({focus:['switched','resized','reactivated'].includes(verdict)?'background':verdict})};
    };
    const input=f.run('verifyInput(state)');
    if(verdict==='background')await input;
    else await assert.rejects(input,/browser_in_use|web_view_changed/);
    assert.deepEqual(f.calls,[]);
  }
});

test('deferred window resizing never calls windows.update and requires a minimized window',async()=>{
  const f=await browserFixture({resizeOnRestore:true});
  const dims={width:810,height:570};
  await assert.rejects(f.send('resize_on_restore',dims),/web_view_changed/);
  f.win.state='minimized';f.win.focused=true;
  await f.inspect();
  f.run('globalThis').fetch=async(url,{body})=>{
    const path=new URL(url).pathname;
    if(path==='/window'){
      assert.deepEqual(JSON.parse(body),{id:'task',state:'minimized',w:980,h:700});
      Object.assign(f.win,dims);
    }else assert.equal(path,'/check');
    return {ok:true,json:async()=>({allowed:true,applied:true})};
  };
  const result=await f.send('resize_on_restore',dims);
  assert.equal(result.browser.windowState,'minimized');assert.equal(result.browser.width,dims.width);
  await f.inspect();f.state.resizeOnRestore=false;
  await assert.rejects(f.send('resize_on_restore',dims),/web_permission/);
});

test('Edge never takes the second fullscreen step after a takeover, revocation or failed minimize',async()=>{
  for(const [change,error] of [
    ['denied',/authorization_revoked/],['changed',/web_view_changed/],['failed',/browser_unverified/],
    ['tab',/web_view_changed/],['focus',/browser_in_use/],['page',/browser_unavailable/],
    ['alreadyVideo',/browser_unavailable/],['moved',/web_changed/],
  ]){
    const f=await browserFixture({family:'Edge'});
    f.win.state='fullscreen';
    await f.inspect();
    let count=0,restores=0;
    f.chrome.windows.update=async()=>{restores++;};
    f.chrome.scripting.executeScript=async()=>[{documentId:'doc1',result:{
      valid:true,pageFullscreen:change==='alreadyVideo'||change==='page'&&count>0}}];
    f.run('globalThis').fetch=async url=>{
      if(new URL(url).pathname==='/window'){
        count++;
        if(change!=='changed')f.win.state='minimized';
        if(change==='focus')f.win.focused=true;
        if(change==='tab')f.tab.active=false;
        if(change==='moved')f.tab.windowId++;
      }
      return {ok:true,json:async()=>({allowed:!count||change!=='denied',applied:change!=='failed'})};
    };
    await assert.rejects(f.send('restore'),error,change);
    assert.equal(restores,0,change);
    assert.equal(count,change==='alreadyVideo'?0:1,change);
  }
});

test('browser zoom switches to per-tab before changing zoom and keeps the document one-shot',async()=>{
  const f=await browserFixture();
  const result=await f.send('zoom',{percent:125});
  assert.equal(result.browser.zoomPercent,125);
  assert.deepEqual(f.calls,[[42,'per-tab'],[42,1.25]]);
  await assert.rejects(f.send('zoom',{percent:75}),/web_view_changed/);
  // A minimized browser can remain the browser's last focused window.
  Object.assign(f.win,{focused:true,state:'minimized'});
  await f.inspect();
  assert.equal(f.state.view.browser.focused,false);
  assert.equal(f.calls.length,2);
});
test('foreground, changed, unmanaged and multi-tab targets fail without any window or activation request',async()=>{
  const f=await browserFixture();
  f.win.focused=true;
  await assert.rejects(f.send('minimize'),/web_view_changed/);
  await f.inspect();
  await assert.rejects(f.send('restore'),/browser_in_use/);
  f.win.focused=false;f.state.manageWindow=false;
  await f.inspect();
  await assert.rejects(f.send('minimize'),/web_permission/);
  f.state.closeWindow=false;
  await f.inspect();
  await assert.rejects(f.send('close_window'),/web_permission/);
  f.state.closeWindow=true;
  await f.inspect();
  await assert.rejects(f.send('close_tab'),/browser_tab_count/);
  f.chrome.tabs.query=async()=>[f.tab,{id:587,active:false}];
  await f.inspect();
  await assert.rejects(f.send('close_window'),/browser_tab_count/);
  assert.deepEqual(f.calls,[]);
  await f.inspect();
  f.win.listeners=[{type:'beforeunload'}];
  await assert.rejects(f.send('close_tab'),/browser_close_guard/);
  assert.deepEqual(f.calls,[]);
  f.win.listeners=[];
  await f.inspect();
  assert.equal((await f.send('close_tab')).closed,'close_tab');
  assert.deepEqual(f.calls,[['removed',42]]);
});
test('closing an inactive tab preserves the selected sibling and checks for a user takeover and possible prompts',async()=>{
  for(const event of ['none','guard','child','lateChild','changed','selected','duringRemoval','lostFocus','noPermission']){
    const f=await browserFixture({allowClose:event!=='noPermission'});
    f.win.focused=true;f.tab.active=false;
    const sibling={id:561,active:true};
    let selections=0,frames=0;
    f.chrome.tabs.query=async query=>{
      if(!query.active)return [f.tab,sibling];
      selections++;
      if(event==='changed'&&selections===2||event==='duringRemoval'&&selections===3)sibling.id++;
      if(event==='lostFocus'&&selections===2)f.win.focused=false;
      if(event==='selected'&&selections===2){f.tab.active=true;return [f.tab];}
      return [sibling];
    };
    f.chrome.scripting.executeScript=async()=>[{documentId:'doc1',result:{
      valid:true,hasSubframes:event==='child'||event==='lateChild'&&++frames===2}}];
    if(event==='guard')f.win.listeners=[{type:'beforeunload'}];
    await f.inspect();
    if(event==='child')f.state.view.browser=await f.run('browserState(state,{hasSubframes:true})');
    if(event==='none'){
      assert.equal((await f.send('close_tab')).closed,'close_tab');
      assert.equal(selections,3);
    }else{
      const reason={guard:/browser_close_guard/,child:/browser_close_guard/,lateChild:/web_view_changed/,
        duringRemoval:/browser_unverified/,noPermission:/web_permission/}[event]??/browser_in_use/;
      await assert.rejects(f.send('close_tab'),reason,event);
    }
    assert.deepEqual(f.calls,['none','duringRemoval'].includes(event)?[['removed',42]]:[],event);
  }
});

test('private web copy retains an unrelated edit selection and canceled paste has no default insertion',{
  skip:!existsSync(edge),timeout:60000
},async t=>{
  const directory=await mkdtemp(join(tmpdir(),'wba-copy-test-'));
  const browser=await startEdge(directory,{sandbox:true});
  t.after(async()=>{
    try{await browser.close();}
    finally{await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:200});}
  });
  const {evaluate}=browser;
  await browser.viewport(900,650);
  await evaluate(`document.body.innerHTML='<input id="a" aria-label="甲" value="花园花园"><textarea id="b" aria-label="乙"></textarea><p>夏日花园</p>';
    b.focus();b.addEventListener('paste',e=>{e.preventDefault();window.fromPaste=e.clipboardData.getData("text/plain");});true`);
  await evaluate(source('page.js')+'\n globalThis.run=(op,args)=>pageOperation(location.href,op,args);true');
  const run=(op,args)=>evaluate('run('+JSON.stringify(op)+','+JSON.stringify(args)+')');
  const read=()=>run('inspect',{textRange:true,allowRead:true,allowEdit:true});
  const first=await read(),input=first.items.find(i=>i.label==='甲');
  const start={snapshot:first.snapshot,key:input.key,expected:'花园花园',piece:'花园',matchAt:2};
  assert.equal((await run('copyText',start)).confirmed,true);
  assert.equal(await evaluate('document.activeElement===b && a.selectionStart===a.selectionEnd'),true);
  await evaluate('a.value="changed"');
  assert.ok((await run('copyText',start)).error);
  const current=await read(),target=current.items.find(i=>i.label==='乙');
  const params={snapshot:current.snapshot,key:target.key,mode:'empty',expected:'',write:true,length:2};
  assert.ok(!(await run('focus',params)).error);
  assert.ok(!(await run('focused',params)).error);
  assert.deepEqual(await run('ready',{...params,paste:'花园'}),{accepted:false});
  assert.equal(await evaluate('window.fromPaste'), '花园');
  assert.equal(await evaluate('b.value'), '');
});

test('returning to a covered tab stops a drag even when the native probe still reports background',async()=>{
  for(const switchBack of [false,true]){
    const f=await browserFixture({focusCheck:true});
    f.tab.active=false;f.win.focused=true;
    const sent=[];
    f.state.delivering=true;
    f.run('globalThis').fetch=async()=>({ok:true,json:async()=>({focus:'background',allowed:true})});
    f.chrome.debugger.sendCommand=async(_dest,method,params)=>{
      sent.push(params.type);
      if(params.type==='mouseMoved'){
        f.tab.active=true;
        f.fire('onActivated',{windowId:81,tabId:42});
        if(switchBack){
          f.tab.active=false;
          f.fire('onActivated',{windowId:81,tabId:76});
        }
      }
    };
    const pending=f.run("press(state,'id',{x:10,y:10},{x:10,y:200},9000)");
    const denied=assert.rejects(pending,/browser_in_use/);
    for(let j=0;j<6;j++){await new Promise(resolve=>setImmediate(resolve));f.run('tick(60)');}
    await denied;
    assert.deepEqual(sent,['mousePressed','mouseMoved','mouseReleased']);
    assert.equal(f.state.pressing,false);
    f.state.interrupted=false;
    assert.equal((await f.run('browserState(state)')).focused,!switchBack);
    if(!switchBack)await assert.rejects(f.run('verifyInput(state)'),/browser_in_use/);
    f.tab.active=false;
    f.fire('onActivated',{windowId:81,tabId:72});
    await f.run('verifyInput(state)');
  }
});

test('a foreground takeover interrupts a held web drag, releases exactly once and sends no further moves',async()=>{
  const f=await browserFixture();
  const sent=[];
  f.state.delivering=true;
  f.chrome.debugger.sendCommand=async(_dest,method,params)=>{
    assert.equal(method,'Input.dispatchMouseEvent');
    sent.push(params.type);
    if(params.type==='mouseMoved')f.win.focused=true;
  };
  const pending=f.run("press(state,'id',{x:10,y:10},{x:10,y:200},9000)");
  const denied=assert.rejects(pending,/browser_in_use/);
  for(let j=0;j<6;j++){await new Promise(resolve=>setImmediate(resolve));f.run('tick(60)');}
  await denied;
  assert.deepEqual(sent,['mousePressed','mouseMoved','mouseReleased']);
  assert.equal(f.state.pressing,false);
});

test('Enter on web fields requires a readable, complete single-line value and a stable form', {
  skip:!existsSync(edge),timeout:60000
},async t=>{
  const folder=await mkdtemp(join(tmpdir(),'background-enter-'));
  let browser;
  t.after(async()=>{
    try{await browser?.close();}
    finally{await rm(folder,{recursive:true,force:true,maxRetries:8,retryDelay:200});}
  });
  browser=await startEdge(folder,{sandbox:true});
  const {evaluate}=browser;
  await browser.viewport(1000,750);
  const html='<form id="form" action="https://example.org/find">'+
    '<input id="query" type="search" value="book"><input id="note" value="新安排">'+
    '<input id="blank" value="   "><textarea id="body">text</textarea>'+
    '<input id="pin" value="1234"><input id="url" type="url" value="https://example.org">'+
    '<input id="masked" value="private" style="-webkit-text-security:disc">'+
    '<input id="long"><input id="password" type="password" value="private"></form>';
  await evaluate('document.body.innerHTML='+JSON.stringify(html)+';document.getElementById("long").value="a".repeat(1900);true');
  await evaluate(source('page.js')+'\n globalThis.run=(op,args)=>pageOperation(location.href,op,args);true');
  const run=(op,args)=>evaluate('run('+JSON.stringify(op)+','+JSON.stringify(args)+')');
  const inspect=allowRead=>run('inspect',{scanMore:true,allowRead});
  const enabled=list=>list.items.filter(x=>x.role==='Edit'&&x.keys?.includes('Enter')).map(v=>v.label);
  assert.deepEqual(enabled(await inspect(false)),[]);
  const list=await inspect(true);
  assert.deepEqual(enabled(list),['query','note']);
  const key=s=>({snapshot:s.snapshot,key:s.items.find(i=>i.label==='query').key,pressKey:'Enter'});
  assert.ok(!(await run('keyfocus',key(list))).error);
  assert.ok(!(await run('keyready',key(list))).error);
  await evaluate('document.getElementById("query").value="changed"');
  assert.equal((await run('keyready',key(list))).error,'control_changed');
  const second=await inspect(true);
  await evaluate('document.querySelector("form").method="post"');
  assert.equal((await run('keyfocus',key(second))).error,'web_view_changed');
  await evaluate('document.activeElement.blur();document.getElementById("query").focus=function(options){HTMLElement.prototype.focus.call(this,options);this.value="swapped"};true');
  const third=await inspect(true);
  assert.equal((await run('keyfocus',key(third))).error,'control_changed');
});

test('mixed content exposes only direct plain paragraphs for a verified literal patch', {
  skip:!existsSync(edge),timeout:60000
},async t=>{
  const folder=await mkdtemp(join(tmpdir(),'background-paragraph-'));
  let browser;
  t.after(async()=>{
    try{await browser?.close();}
    finally{await rm(folder,{recursive:true,force:true,maxRetries:8,retryDelay:200});}
  });
  browser=await startEdge(folder,{sandbox:true});
  const {evaluate,call}=browser;
  await browser.viewport(1000,750);
  await evaluate('document.body.innerHTML='+JSON.stringify(
    '<div contenteditable id="draft"><h2>Title</h2><p>Hello world</p><p><a href="/">private-link</a></p>'+
    '<p contenteditable="false">private-widget</p><p style="opacity:0">private-opacity</p>'+
    '<p><span>private-styled</span></p><p><img alt="private-media"></p></div>'));
  await evaluate(source('page.js')+'\n globalThis.run=(op,args)=>pageOperation(location.href,op,args);true');
  const run=(op,args)=>evaluate('run('+JSON.stringify(op)+','+JSON.stringify(args)+')');
  const list=options=>run('inspect',{allowEdit:true,allowRead:true,inlineText:true,textRange:true,scanMore:true,...options});
  for(const opt of [{allowRead:false},{inlineText:false},{allowEdit:false},{}]){
    const {items}=await list(opt);
    assert.doesNotMatch(JSON.stringify(items),/private-/);
    const allowed=!Object.keys(opt).length;
    assert.equal(items.filter(x=>x.editable).length,allowed?1:0);
    assert.equal(items.filter(x=>x.patchOnly).length,allowed?1:0);
    if(opt.allowRead===false)assert.ok(!items.some(x=>x.text));
  }
  const params=async()=>{
    const {items,snapshot}=await list({});
    const {key}=items.find(v=>v.text==='Hello world');
    return {snapshot,key,mode:'patch',write:true,expected:'Hello world',start:6,end:11,length:8,multilinePatch:false};
  };
  const stale=await params();
  assert.equal((await run('focus',{...stale,mode:'replace'})).error,'invalid_write');
  await evaluate('document.querySelector("p").replaceWith(document.querySelector("p").cloneNode(true));true');
  assert.ok((await run('focus',stale)).error);
  const patch=await params();
  for(const step of ['focus','focused','ready'])assert.ok(!(await run(step,patch)).error,step);
  await call('Input.insertText',{text:'世界'});
  assert.equal((await run('written',{...patch,value:'Hello 世界'})).confirmed,true);
  assert.equal(await evaluate('document.querySelector("a").textContent'),'private-link');
});

test('popup keeps new permissions off, handles tab loading, and prioritizes disconnect over live view',{
  skip:!existsSync(edge),timeout:60000
},async t=>{
  const directory=await mkdtemp(join(tmpdir(),'wba-popup-'));
  let browser;
  t.after(async()=>{
    try{await browser?.close();}
    finally{await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:200});}
  });
  browser=await startEdge(directory,{sandbox:true});
  const {evaluate,wait}=browser;
  const html=source('popup.html').split('<body>')[1].split('</body>')[0];
  await evaluate('document.body.innerHTML='+JSON.stringify(html)+';true');
  const shim=[
    'const el=id=>document.getElementById(id);',
    'const demoTab={id:7,windowId:4,status:"loading",url:"https://example.org/guide"};',
    'const seen=[];let updated,tick,finishShare;',
    'const paired={connected:true,tabId:7,origin:"https://example.org",canShare:true,until:Date.now()+120000};',
    'const setInterval=callback=>{tick=callback};',
    'const chrome={tabs:{query:async()=>[{...demoTab}],onUpdated:{addListener:fn=>{updated=fn}}},',
    ' runtime:{async sendMessage(request){seen.push(request);',
    ' if(request.op==="connect")return paired;',
    ' if(request.op==="share")return new Promise(r=>{finishShare=()=>r({...paired,sharing:true})});',
    ' return {connected:false};}}};',
    source('popup.js'),
    'globalThis.ui={el,demoTab,seen,tick:()=>tick(),end:()=>finishShare(),change:info=>updated(7,info)};true'
  ].join('\n');
  await evaluate('(()=>{'+shim+'})()');
  await wait('ui.el("status").textContent==="加载中"&&ui.el("pair").hidden');
  await evaluate('ui.demoTab.status="complete";ui.tick();true');
  await wait('!ui.el("pair").hidden');
  await evaluate('ui.el("lang").click();true');
  assert.equal(await evaluate('ui.el("status").textContent'),'Ready');
  assert.equal(await evaluate('document.querySelectorAll("input:checked").length'),0);
  await evaluate('ui.el("frames").click();ui.el("nested").click();ui.el("frames").click();true');
  assert.equal(await evaluate('ui.el("extra").textContent'),'All off');
  await evaluate('ui.el("code").value="1234."+"a".repeat(32);ui.el("background").click();ui.el("connect").click();true');
  await wait('ui.el("status").textContent==="Paired"');
  const [sent]=await evaluate('ui.seen.filter(m=>m.op==="connect")');
  assert.equal(sent.background,true);
  for(const flag of ['frames','nested','sameOrigin','manageWindow','allowClose','closeWindow'])assert.equal(sent[flag],false);
  assert.equal(await evaluate('ui.el("code").value'), '');
  await evaluate('ui.el("share").click();ui.el("stop").click();true');
  await wait('ui.el("status").textContent==="Ready"');
  await evaluate('ui.end();true');
  await wait('!ui.el("share").disabled');
  assert.deepEqual(await evaluate('ui.seen.slice(-2).map(r=>r.op)'),['share','stop']);
  assert.equal(await evaluate('ui.el("status").textContent'),'Ready');
  await evaluate('ui.el("code").value="test";ui.el("allowClose").click();ui.change({url:"https://example.org/new"});true');
  assert.equal(await evaluate('ui.el("pair").hidden&&ui.el("code").value===""&&!ui.el("allowClose").checked'),true);
  assert.equal(await evaluate('ui.el("status").textContent'),'Unavailable');
});
