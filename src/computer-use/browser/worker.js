'use strict';
importScripts('page.js');

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const need=(yes,code='web_changed')=>{if(!yes)throw Error(code);};
let current,closing;
async function post(s,path,data={},ms=14000){
  const response=await fetch(s.endpoint+path,{
    method:'POST',cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',
    headers:{'Content-Type':'application/json','X-Background-Extension':chrome.runtime.id,
      ...(s.token?{Authorization:'Bearer '+s.token}:{})},
    body:JSON.stringify(data),signal:AbortSignal.timeout(ms),
  });
  need(response.ok,'web_disconnected');
  return response.json();
}
function stable(s){
  need(current===s&&Date.now()<s.until);
  need(!s.changing&&(s.running===undefined||s.running===s.revision),'web_view_changed');
}
async function verify(s){
  stable(s);
  const rev=s.revision;
  const [tab,frame]=await Promise.all([chrome.tabs.get(s.id),chrome.webNavigation.getFrame({tabId:s.id,frameId:0})]);
  stable(s);
  need(rev===s.revision,'web_view_changed');
  need(current===s&&(tab.active||s.background)&&!tab.frozen&&!tab.discarded&&!tab.incognito&&!tab.pendingUrl&&tab.windowId===s.windowId&&
    tab.url===s.url&&frame?.documentId===s.doc&&frame.url===s.url&&frame.documentLifecycle==='active');
  return tab;
}
async function page(s,op,args={}){
  await verifyInput(s);
  const views=await chrome.scripting.executeScript({
    target:{tabId:s.id,documentIds:[s.doc]},world:'ISOLATED',func:pageOperation,args:[s.url,op,args],
  });
  stable(s);
  const answer=views[0]?.result;
  need(current===s&&views.length===1&&views[0].documentId===s.doc&&answer);
  need(!answer.error,answer.error);
  return answer;
}
// Chrome can keep focused=true for its last active window even while that
// window is iconic. Only a non-minimized window can own visible user input.
const inUse=win=>win.state!=='minimized'&&win.focused!==false;
async function windowInUse(s,win,active){
  // An explicit return to the paired tab has priority over a covering
  // window. Do not confuse this with a tab which was selected all along.
  if(active&&s.reselected&&win.state!=='minimized')return true;
  if(!s.focusCheck||win.state==='minimized')return inUse(win);
  // Only an explicit verdict for this paired window may overrule the browser.
  // A NULL foreground on the user's desktop is not a background verdict.
  const {focus}=await post(s,'/focus',{id:s.jobId,state:win.state,w:win.width,h:win.height},1450);
  stable(s);
  need(focus!=='web_view_changed','web_view_changed');
  // A switch during the native round trip invalidates the result. Do not
  // dispatch to a tab that has just become the user's selected document.
  const [latest,tab]=await Promise.all([chrome.windows.get(s.windowId),verify(s)]);
  need(latest.state===win.state&&latest.width===win.width&&latest.height===win.height&&
    tab.active===active,'web_view_changed');
  if(active&&s.reselected||!win.focused&&latest.focused)return true;
  if(focus==='inactive_desktop')return inUse(latest);
  return focus!=='background';
}
async function verifyInput(s){
  const tab=await verify(s);
  // Yield if the user takes back the paired page, including during a drag.
  // The pressed button is released in press()'s finally block.
  if(s.delivering&&tab.active){
    need(!s.startedInactive,'browser_in_use');
    const win=await chrome.windows.get(s.windowId);
    need(!await windowInUse(s,win,true),'browser_in_use');
    stable(s);
  }
  need(!s.interrupted,'browser_in_use');
}
async function check(s,id){
  stable(s);
  const answer=await post(s,'/check',{id},2000);
  need(answer.allowed,'authorization_revoked');
  await verifyInput(s);
}
async function command(s,method,args){
  // Releases must still reach the paired document when the operator takes over.
  if(args?.type==='mouseReleased'||args?.type==='keyUp')await verify(s);
  else await verifyInput(s);
  need(s.attached,'web_permission');
  return chrome.debugger.sendCommand({tabId:s.id},method,args);
}
async function attach(s){
  if(s.attached)return;
  await verify(s);
  try{await chrome.debugger.attach({tabId:s.id},'1.3');}
  catch{throw Error('web_permission');}
  if(current!==s){
    await chrome.debugger.detach({tabId:s.id}).catch(()=>{});
    throw Error('web_changed');
  }
  s.attached=true;
  await sleep(380); // Browser warning bars can resize the content viewport.
  await verify(s);
}
async function stop(s){
  if(!s||s!==current)return closing;
  current=null;
  const tasks=[];
  if(s.live)tasks.push(endShare(s));
  if(s.token)tasks.push(post(s,'/leave',{},1600).catch(()=>{}));
  if(s.attached){
    s.attached=false;
    tasks.push(chrome.debugger.detach({tabId:s.id}).catch(()=>{}));
  }
  tasks.push(chrome.action.setBadgeText({text:'',tabId:s.id}).catch(()=>{}));
  tasks.push(chrome.scripting.executeScript({target:{tabId:s.id,documentIds:[s.doc]},world:'ISOLATED',
    func:pageOperation,args:[s.url,'reset',{}]}).catch(()=>{}));
  closing=Promise.race([Promise.allSettled(tasks),sleep(2000)]);
  await closing;
  closing=null;
}
async function inspect(s,id,withImage,hidden,allowEdit,allowRead,scanMore,fieldPage,scrollMetrics,pageRead,passages,screenOnly){
  s.view=null;
  need(!passages||s.passages&&s.textRange&&allowRead&&!withImage&&!scanMore,'invalid_control');
  const view=await page(s,'inspect',screenOnly?{screenOnly:true}:{...s.tableRows?{tableRows:true}:{},...s.inlineText?{inlineText:true}:{},...passages?{passages:true}:{},pageRead:pageRead===true,scrollMetrics:scrollMetrics===true,...s.textRange?{textRange:true}:{},...s.cards?{cards:true}:{},frames:s.frames===true,nested:s.nested===true,...scanMore?{scanMore:true}:{},
    ...scanMore&&allowRead&&fieldPage?{fieldPage}:{},allowEdit:allowEdit===true,allowRead:allowRead===true});
  const width=view.width,height=view.height;
  need(width>0&&height>0,'snapshot_failed');
  // A minimized Chromium window can stop producing compositor frames entirely.
  // Keep layout and input usable. Never serve an earlier screenshot in its place.
  if(withImage){
    let data;
    if(hidden){
      data=await tabFrame(s,id,view);
      if(data)view.surface=true;
    }else if(!s.captureBlocked){
      const capture=command(s,'Page.captureScreenshot',{format:'png',fromSurface:true,captureBeyondViewport:false});
      ({data}=await Promise.race([capture.catch(()=>({})),sleep(2200).then(()=>({}))]));
      if(!data)s.captureBlocked=true;
    }
    if(data){
      const header=Uint8Array.from(atob(data.slice(0,32)),c=>c.charCodeAt(0));
      const dv=new DataView(header.buffer);
      const w=dv.getUint32(16),h=dv.getUint32(20);
      // innerWidth / innerHeight are rounded independently to CSS pixels.
      // At 500% zoom a single CSS pixel can span five captured pixels.
      const aspectOK=Math.abs(w/width-h/height)<0.01||
        (hidden&&Math.abs(w*height-h*width)<=w+h);
      if(w>0&&h>0&&w*h<=10000000&&data.length<=12582912&&aspectOK){
        view.png=data;view.width=w;view.height=h;
        for(const item of view.items){
          item.x=Math.floor(item.x*w/width);
          item.y=Math.floor(item.y*h/height);
        }
      }
    }
  }
  const frame=await page(s,'frame',{snapshot:view.snapshot});
  const tab=await verify(s);
  view.inactive=!tab.active;
  view.minimized=(await chrome.windows.get(s.windowId)).state==='minimized';
  if(view.minimized||view.inactive)s.reselected=false;
  if(view.png&&hidden!==(view.inactive||view.minimized))throw Error('web_view_changed');
  if(s.browserTools){
    try{view.browser=await browserState(s,frame);}
    catch{/* Nonstandard windows can still use page operations. */}
  }
  s.view={browser:view.browser,inactive:view.inactive,snapshot:view.snapshot,formatted:new Set(view.items.filter(t=>t.format).map(t=>t.key)),width,height,sx:width/view.width,sy:height/view.height};
  return view;
}
const mouse=(s,type,p,fields)=>command(s,'Input.dispatchMouseEvent',{type,...p,...fields});
async function press(s,id,p,end,duration,clickCount=1,via=[]){
  await check(s,id);
  const moves=[];
  let here=p,failed=false;
  try{
    s.pressing=true;
    await mouse(s,'mousePressed',p,{button:'left',buttons:1,clickCount});
    if(end){
      const points=[p,...via,end];
      const parts=points.length-1;
      const count=Math.max(2,Math.ceil(duration/(parts*28)));
      const start=Date.now();
      for(let j=0;j<parts;j++)for(let i=1;i<=count;i++){
        const t=i/count,a=points[j],b=points[j+1];
        await sleep(Math.max(0,start+(j+t)*duration/parts-Date.now()));
        await check(s,id);
        stable(s);
        need(!failed&&s.attached,'background_failed');
        here={x:Math.round(a.x+(b.x-a.x)*t),y:Math.round(a.y+(b.y-a.y)*t)};
        // Commands on one debugger session are ordered. On a hidden tab the
        // acknowledgments can be throttled to 1 Hz. Queue movement in order,
        // release on time, then wait for *all* acknowledgments before success.
        moves.push(chrome.debugger.sendCommand({tabId:s.id},'Input.dispatchMouseEvent',
          {type:'mouseMoved',...here,button:'left',buttons:1}).catch(()=>{failed=true;}));
      }
    }
  }finally{
    s.pressing=false;
    if(current===s&&s.attached)await mouse(s,'mouseReleased',here,{button:'left',buttons:0,clickCount});
  }
  await Promise.all(moves);
  need(!failed,'background_failed');
}
async function operate(s,id,task){
  const {op,snapshot,key}=task;
  const view=s.view;s.view=null;
  need(view&&view.snapshot===snapshot,'web_view_changed');
  const position=(x,y)=>{
    need(Number.isSafeInteger(x)&&Number.isSafeInteger(y),'invalid_coordinates');
    // Map the pixel centre, not its top-left edge. The returned bitmap can
    // differ from the CSS viewport by both zoom and tab capture rounding.
    const p={x:Math.floor((x+.5)*view.sx),y:Math.floor((y+.5)*view.sy)};
    need(p.x>=1&&p.y>=1&&p.x<view.width-1&&p.y<view.height-1,'invalid_coordinates');
    return p;
  };
  const target=key?{snapshot,key}:{snapshot,...position(task.x,task.y)};
  if(task.selectText!==undefined){
    const valid=t=>typeof t==='string'&&t.length>0&&t.length<=1800&&t.isWellFormed()&&
      !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(t);
    need(op==='drag'&&s.textRange&&key&&task.toKey===undefined&&task.rangeValue===undefined&&!task.via&&
      valid(task.expected)&&valid(task.selectText),'invalid_control');
    const args={...target,matchAt:task.matchAt,expected:task.expected.replace(/\r\n?/g,'\n'),piece:task.selectText.replace(/\r\n?/g,'\n')};
    await check(s,id);
    const copy=task.copy===true&&s.browserTools;
    // A private copy checks the live range without replacing the user's selection.
    if(copy)need((await page(s,'copyText',args)).confirmed,'action_unverified');
    else await page(s,'textRange',args);
    await sleep(85);
    await check(s,id);
    need((await page(s,copy?'copyText':'selectedText',args)).confirmed,'action_unverified');
  }else if(op==='drag'&&task.toKey!==undefined){
    need(s.cards&&key&&typeof task.toKey==='string'&&key!==task.toKey&&task.rangeValue===undefined&&!task.via,'invalid_parameters');
    await check(s,id);
    need((await page(s,'drop',{...target,toKey:task.toKey})).sent===true,'action_unverified');
  }else if(op==='drag'&&key){
    need(Number.isFinite(task.rangeValue)&&!task.via,'invalid_parameters');
    const args={...target,value:task.rangeValue};
    await check(s,id);
    await page(s,'range',args);
    await sleep(100);
    need((await page(s,'ranged',args)).confirmed,'action_unverified');
  }else if(op==='set_value'){
    need(key&&typeof task.value==='string'&&task.value.length>=1&&task.value.length<=1800,'invalid_write');
    const value=task.value.replace(/\r\n?/g,'\n');
    const mode=task.editMode||'empty';
    const expected=typeof task.expected==='string'?task.expected.replace(/\r\n?/g,'\n'):'';
    need(mode==='empty'?task.expected===undefined:['append','replace','patch'].includes(mode)&&
      expected.length>=1&&expected.length<=1800,'invalid_write');
    let range={},after=mode==='append'?expected+value:value;
    if(mode==='patch'){
      need(typeof task.match==='string'&&task.match.length>0,'invalid_write');
      const piece=task.match.replace(/\r\n?/g,'\n');
      const start=task.matchAt===undefined?expected.indexOf(piece):task.matchAt,end=start+piece.length;
      need(Number.isSafeInteger(start)&&start>=0&&expected.slice(start,end)===piece&&piece.length<expected.length&&
        (task.matchAt!==undefined||start===expected.lastIndexOf(piece)),'invalid_write');
      const boundaries=new Intl.Segmenter('und',{granularity:'grapheme'}).segment(expected);
      need(boundaries.containing(start)?.index===start&&(end===expected.length||boundaries.containing(end)?.index===end),'invalid_write');
      range={start,end,multilinePatch:value.includes('\n')};
      after=expected.slice(0,start)+value+expected.slice(end);
    }else need(task.match===undefined,'invalid_write');
    need(after.length<=1800,'invalid_write');
    const args={...target,write:true,mode,expected,...range,length:after.length,multiline:after.includes('\n')};
    await check(s,id);
    if(view.formatted.has(key)){
      need(mode==='empty'||mode==='replace','invalid_write');
      await page(s,'formatted',{...args,value:after});
    }else{
      await page(s,'focus',args);
      await check(s,id);
      await page(s,'focused',args);
      // Check focus, value and selection again after selectionchange handlers.
      await check(s,id);
      const paste=task.paste===true&&s.browserTools;
      const proceed=!paste||(await page(s,'ready',{...args,paste:value})).accepted;
      if(proceed){
        if(paste)await check(s,id);
        await page(s,'ready',args);
        await command(s,'Input.insertText',{text:value});
      }
    }
    await sleep(160);
    const result=await page(s,'written',{snapshot,key,value:after});
    need(result.confirmed,'write_unverified');
  }else if(op==='press_key'){
    const vk={ArrowUp:38,ArrowDown:40,ArrowLeft:37,ArrowRight:39,Home:36,End:35,PageUp:33,PageDown:34,Enter:13,Escape:27,Space:32};
    const code=task.pressKey;
    need(key&&Object.hasOwn(vk,code),'invalid_parameters');
    const fields={key:code==='Space'?' ':code,code,windowsVirtualKeyCode:vk[code],nativeVirtualKeyCode:vk[code]};
    await check(s,id);
    await page(s,'keyfocus',{...target,pressKey:code});
    await check(s,id);
    await page(s,'keyready',{...target,pressKey:code});
    // Chromium needs a character-bearing keyDown for native button activation.
    const text=code==='Enter'?'\r':code==='Space'?' ':null;
    try{await command(s,'Input.dispatchKeyEvent',{...fields,...text?{type:'keyDown',text,unmodifiedText:text}:{type:'rawKeyDown'}});}
    finally{if(current===s&&s.attached)await command(s,'Input.dispatchKeyEvent',{...fields,type:'keyUp'});}
  }else if(op==='click'&&['expand','collapse'].includes(task.gesture)){
    need(key&&task.optionIndex===undefined,'invalid_control');
    const args={...target,open:task.gesture==='expand'};
    const point=await page(s,'disclosure',args);
    await press(s,id,point);
    let confirmed=false;
    for(let i=0;i<8&&!confirmed;i++){
      await sleep(75);
      confirmed=(await page(s,'expansion',args)).confirmed;
    }
    need(confirmed,'action_unverified');
  }else if(op==='click'&&task.optionIndex!==undefined){
    const optionIndex=task.optionIndex;
    need(key&&Number.isInteger(optionIndex)&&optionIndex>=0&&optionIndex<100,'invalid_control');
    await check(s,id);
    await page(s,'choose',{...target,optionIndex});
    await sleep(65);
    need((await page(s,'chosen',{...target,optionIndex})).confirmed,'control_changed');
  }else if(op==='scroll'){
    need(Number.isInteger(task.steps)&&task.steps!==0&&Math.abs(task.steps)<=10,'invalid_parameters');
    await check(s,id);
    const axis=task.axis||'y';
    need(axis==='x'||axis==='y','invalid_parameters');
    const delta=(axis==='x'?120:-120)*task.steps;
    const p=await page(s,'scroll',{...target,axis,direction:Math.sign(delta)});
    await mouse(s,'mouseWheel',p,{deltaX:axis==='x'?delta:0,deltaY:axis==='x'?0:delta});
    let moved=false;
    for(let i=0;i<15&&!moved;i++){
      await sleep(115);
      moved=(await page(s,'scrolled',{snapshot,axis,direction:Math.sign(delta)})).moved;
    }
    need(moved,'web_scroll_unverified');
  }else{
    need(op==='click'||op==='drag','invalid_parameters');
    need(!task.gesture||op==='click'&&['hover','double'].includes(task.gesture),'invalid_parameters');
    const p=await page(s,task.gesture==='double'?'double_start':'point',target);
    if(task.gesture==='hover'){
      await check(s,id);
      await mouse(s,'mouseMoved',p,{button:'none',buttons:0});
    }else if(task.gesture==='double'){
      await press(s,id,p);
      const again=await page(s,'double_end',target);
      await press(s,id,again,null,0,2);
    }else if(op==='drag'){
      need(!key&&Number.isInteger(task.durationMs)&&task.durationMs>=100&&task.durationMs<=(s.browserTools?10000:1200),'invalid_parameters');
      const end=await page(s,'point',{snapshot,...position(task.toX,task.toY)});
      let via=[];
      if(task.via!==undefined){
        need(Array.isArray(task.via)&&task.via.length>0&&task.via.length<=(s.browserTools?128:12),'invalid_parameters');
        via=task.via.map(pt=>position(pt.x,pt.y));
        const points=[p,...via,end];
        need(points.slice(1).every((q,i)=>q.x!==points[i].x||q.y!==points[i].y),'invalid_coordinates');
        await page(s,'path',{snapshot,points});
      }
      await press(s,id,p,end,task.durationMs,1,via);
    }else await press(s,id,p);
  }
  return {confirmed:true};
}
// Inspect only the presence of a close guard. Do not fire beforeunload,
// serialize a handler, dismiss a prompt or accept any script from the caller.
async function checkClose(s){
  const group='close-check';
  try{
    const win=await command(s,'Runtime.evaluate',{expression:'window',silent:true,throwOnSideEffect:true,objectGroup:group});
    need(!win.exceptionDetails&&win.result?.objectId,'browser_close_guard');
    const {listeners}=await command(s,'DOMDebugger.getEventListeners',{objectId:win.result.objectId,depth:1});
    need(Array.isArray(listeners)&&!listeners.some(l=>l.type==='beforeunload'),'browser_close_guard');
  }catch{throw Error('browser_close_guard');}
  finally{
    if(current===s&&s.attached)await chrome.debugger.sendCommand({tabId:s.id},'Runtime.releaseObjectGroup',{objectGroup:group}).catch(()=>{});
  }
}
// Browser operations are scoped to the original tab and window. Never accept
// an id from the caller, activate a tab, or try to "restore" OS focus.
async function browserState(s,frame){
  const [win,tabs,zoom]=await Promise.all([chrome.windows.get(s.windowId),
    chrome.tabs.query({windowId:s.windowId}),chrome.tabs.getZoom(s.id)]);
  stable(s);
  const tab=tabs.find(t=>t.id===s.id);
  need(tab&&win.type==='normal'&&Number.isFinite(zoom),'browser_unavailable');
  const focused=await windowInUse(s,win,tab.active);
  return {windowState:win.state,focused,active:tab.active,onlyTab:tabs.length===1,
    ...frame?.pageFullscreen?{pageFullscreen:true}:{},
    // An unexamined subframe may prompt on close. Never put that prompt
    // in front of someone using a sibling tab.
    ...frame?.hasSubframes&&focused&&!tab.active?{tabCloseGuarded:true}:{},
    width:win.width,height:win.height,zoomPercent:Math.round(zoom*100)};
}
async function selectedSibling(s,expected){
  // Keep the sibling's opaque id inside this operation. No title, URL or
  // contents of the user's active page are sent back to the broker.
  const [tabs,win]=await Promise.all([chrome.tabs.query({windowId:s.windowId,active:true}),chrome.windows.get(s.windowId)]);
  stable(s);
  const id=tabs[0]?.id;
  need(tabs.length===1&&Number.isInteger(id)&&id!==s.id&&win.focused===true&&
    win.state!=='minimized'&&win.state!=='fullscreen'&&(expected===undefined||id===expected),
    s.removed?'browser_unverified':'browser_in_use');
  return id;
}
async function manageBrowser(s,id,task){
  const {action,percent,width,height,snapshot}=task,view=s.view;
  s.view=null;
  need(s.browserTools&&view?.browser&&view.snapshot===snapshot,'web_view_changed');
  const closingTab=action==='close_tab'||action==='close_window';
  const state={minimize:'minimized',restore:'normal',maximize:'maximized',resize:'normal',resize_on_restore:'minimized'}[action];
  const resizing=action==='resize'||action==='resize_on_restore';
  if(action==='zoom')need(Number.isSafeInteger(percent)&&percent>=25&&percent<=500,'invalid_parameters');
  else if(closingTab)need(action==='close_window'?s.closeWindow:s.allowClose,'web_permission');
  else{
    need(s.manageWindow&&typeof state==='string','web_permission');
    if(action==='resize_on_restore')need(s.resizeOnRestore,'web_permission');
    if(resizing)need(Number.isSafeInteger(width)&&width>=500&&width<=7680&&
      Number.isSafeInteger(height)&&height>=360&&height<=4320,'invalid_parameters');
  }
  const frame=await page(s,'frame',{snapshot});
  await check(s,id);
  const before=await browserState(s,frame);
  need(!frame.pageFullscreen,'browser_unavailable');
  need(JSON.stringify(before)===JSON.stringify(view.browser),'web_view_changed');
  const besideUser=before.focused&&!before.active&&action==='close_tab'&&!before.onlyTab&&s.background;
  need(!before.focused||!before.active&&action==='zoom'||besideUser,'browser_in_use');
  const exitFull=before.windowState==='fullscreen';
  need(!exitFull||action==='restore'&&['Chrome','Edge'].includes(s.family)&&before.active,'browser_unavailable');
  stable(s);
  if(closingTab){
    // Even for close_window remove just our tab. A concurrently opened tab
    // must survive. A canceled beforeunload is never treated as success.
    need(before.onlyTab===(action==='close_window'),'browser_tab_count');
    need(!before.tabCloseGuarded,'browser_close_guard');
    const sibling=besideUser?await selectedSibling(s):undefined;
    await checkClose(s);
    const finalFrame=await page(s,'frame',{snapshot});
    await check(s,id);
    if(besideUser)await selectedSibling(s,sibling);
    need(JSON.stringify(await browserState(s,finalFrame))===JSON.stringify(before),'web_view_changed');
    if(before.onlyTab){
      // This starts the helper's removal wait. Finish all focus checks first.
      need((await post(s,'/closing',{id},1800)).allowed,'authorization_revoked');
    }
    stable(s);
    need(!s.interrupted,'browser_in_use');
    s.ending=true;
    await chrome.tabs.remove(s.id).catch(()=>{throw Error('browser_unverified');});
    for(let i=0;i<30;i++){
      stable(s);
      if(s.removed){
        need(s.windowClosing===before.onlyTab,'browser_unverified');
        if(besideUser){
          try{await selectedSibling(s,sibling);}
          catch{throw Error('browser_unverified');}
        }
        return {confirmed:true,closed:action};
      }
      await sleep(50);
    }
    throw Error('browser_unverified');
  }
  if(exitFull){
    if(s.family==='Edge'){
      // Both direct restore and windows.update({state:'minimized'}) can
      // transiently activate Edge. Start with SW_SHOWMINNOACTIVE, then
      // allow Edge to leave fullscreen only from a verified background state.
      const reply=await post(s,'/window',{id,state:'fullscreen',w:before.width,h:before.height},3500);
      need(reply.applied,reply.error||'browser_unverified');
      await sleep(450);
      await check(s,id);
      const mid=await browserState(s);
      need(mid.windowState==='minimized'&&mid.active&&mid.onlyTab===before.onlyTab,'web_view_changed');
      need(!(await page(s,'visibility')).pageFullscreen,'browser_unavailable');
      await check(s,id);
      need((await verify(s)).active,'web_view_changed');
      const last=await chrome.windows.get(s.windowId);
      need(last.state==='minimized'&&last.focused===false,'browser_in_use');
      stable(s);
      await chrome.windows.update(s.windowId,{state:'normal',focused:false});
    }else await chrome.windows.update(s.windowId,{state:'normal'});
  }else if(action==='zoom'){
    const opts=await chrome.tabs.getZoomSettings(s.id);
    need(opts.mode==='automatic','browser_unavailable');
    if(opts.scope!=='per-tab'){
      await check(s,id);
      await chrome.tabs.setZoomSettings(s.id,{mode:'automatic',scope:'per-tab'});
    }
    await check(s,id);
    need((await chrome.tabs.getZoomSettings(s.id)).scope==='per-tab','browser_unavailable');
    need(!(await verify(s)).active||!await windowInUse(s,await chrome.windows.get(s.windowId),true),'browser_in_use');
    await chrome.tabs.setZoom(s.id,percent/100);
  }else{
    if(action==='resize')need(before.windowState==='normal','browser_restore_first');
    if(action==='resize_on_restore')need(before.windowState==='minimized','web_view_changed');
    if(resizing||state!==before.windowState){
      // windows.update({state:'normal'}) can activate the browser on Windows.
      // Ask the bound helper only after checking the document, grant and state.
      const reply=await post(s,'/window',{id,state:before.windowState,w:before.width,h:before.height},3500);
      need(reply.applied,reply.error||'browser_unverified');
    }
  }
  for(let i=0;i<16;i++){
    await sleep(75);
    const after=await browserState(s);
    need(!after.focused||before.focused&&!after.active,'browser_in_use');
    need(after.active===before.active,'web_view_changed');
    if(action==='zoom'?after.zoomPercent===percent:
      after.windowState===state&&(!resizing||after.width===width&&after.height===height))
      return {confirmed:true,browser:after};
  }
  throw Error('browser_unverified');
}
async function execute(s,id,task){
  s.interrupted=false;
  if(task?.op==='browser')return manageBrowser(s,id,task);
  need(['inspect','click','scroll','drag','set_value','press_key'].includes(task?.op),'invalid_parameters');
  let emulate=false;
  s.delivering=s.browserTools&&task.op!=='inspect'&&!task.copy;
  s.startedInactive=s.delivering&&s.view?.inactive===true;
  try{
    await check(s,id);
    const fresh=!s.attached;
    await attach(s);
    const inactive=!(await verify(s)).active;
    const minimized=(await chrome.windows.get(s.windowId)).state==='minimized';
    // On Edge the new debugger bar can leave the covered renderer at its
    // pre-attach size indefinitely. Resolve that layout change before the
    // first observation using the same tab-only emulation as later input.
    const settle=fresh&&s.browserTools&&!inactive&&task.op==='inspect';
    emulate=(settle||task.op!=='inspect'&&task.selectText===undefined)&&(inactive||(await page(s,'visibility')).hidden);
    if(emulate){
      await command(s,'Emulation.setFocusEmulationEnabled',{enabled:true});
      await sleep(220);
    }
    await check(s,id);
    return task.op==='inspect'?await inspect(s,id,task.image,minimized||inactive,task.allowEdit,task.allowRead,task.scanMore,task.fieldPage,task.scrollMetrics,task.pageRead,task.passages,task.screenOnly):await operate(s,id,task);
  }finally{
    s.delivering=false;s.startedInactive=false;
    if(emulate&&s===current&&s.attached){
      try{await chrome.debugger.sendCommand({tabId:s.id},'Emulation.setFocusEmulationEnabled',{enabled:false});}
      catch{await stop(s);}
    }
  }
}
async function poll(s){
  try{
    while(s===current&&Date.now()<s.until){
      const {wait,stop:halt,id,task}=await post(s,'/poll');
      if(halt||current!==s)break;
      await heartbeat(s);
      if(wait)continue;
      // A frozen renderer may not return a debugger promise. Detach before
      // the broker's own deadline to avoid retaining a stale session.
      const watchdog=setTimeout(()=>void stop(s),8500+(task.op==='drag'&&s.browserTools?Math.min(10000,task.durationMs||0):0));
      let result;
      try{
        need(!s.live?.opening,'web_busy');
        s.working=true;s.jobId=id;
        if(task.op==='inspect'&&(s.sameOrigin||s.frames)){
          for(let k=0;k<20&&current===s;k++){
            if(!s.changing&&(await chrome.tabs.get(s.id)).status==='complete')break;
            await sleep(95);
          }
          need((await chrome.tabs.get(s.id)).status==='complete','web_view_changed');
        }
        s.running=s.revision;
        const value=await execute(s,id,task);
        // Mouse released on a link. Report delivery only. All references are
        // invalidated immediately and a new inspect is mandatory on arrival.
        if(!s.ending&&(!s.sameOrigin||task.op!=='click'||task.gesture||task.optionIndex!==undefined))await verify(s);
        result={id,ok:true,result:value};
      }catch(e){
        const code=/^[a-z_]{1,40}$/.test(e.message)?e.message:'background_failed';
        result={id,ok:false,error:code};
      }finally{s.working=false;s.jobId=undefined;s.running=undefined;clearTimeout(watchdog);}
      if(current!==s)break;
      await post(s,'/result',result);
      if(s.ending)break;
    }
  }catch{/* A broken connection always requires a new pairing. */}
  finally{await stop(s);}
}
function sameOriginUrl(url,origin){
  try{
    const u=new URL(url);
    return (u.protocol==='https:'||u.protocol==='http:')&&u.origin===origin&&!u.username&&!u.password;
  }catch{return false;}
}
async function connect(tab,{code,background,sameOrigin,frames,nested,manageWindow,allowClose,closeWindow,popupWidth,popupHeight}){
  const parts=/^([1-9]\d{0,4})\.([A-Za-z0-9_-]{32})$/.exec(code);
  need(parts&&+parts[1]>=1024&&+parts[1]<=65535,'invalid_code');
  need(tab?.active&&!tab.incognito&&!tab.pendingUrl&&tab.status==='complete'&&/^https?:\/\//.test(tab.url),'invalid_tab');
  need(sameOriginUrl(tab.url,new URL(tab.url).origin),'invalid_tab');
  const frame=await chrome.webNavigation.getFrame({tabId:tab.id,frameId:0});
  need(frame?.documentId&&frame.url===tab.url&&!current&&!closing,'web_busy');
  const s=current={id:tab.id,family:/Edg\//.test(navigator.userAgent)?'Edge':'Chrome',background:background===true,windowId:tab.windowId,url:tab.url,origin:new URL(tab.url).origin,
    sameOrigin:sameOrigin===true,frames:frames===true,nested:frames===true&&nested===true,revision:0,doc:frame.documentId,until:Date.now()+10000,endpoint:'http://127.0.0.1:'+parts[1],attached:false};
  try{
    await verify(s);
    const win=await chrome.windows.get(s.windowId);
    const focusCheck=win?.type==='normal'&&['normal','maximized','fullscreen'].includes(win.state);
    const bounds=win?{state:win.state,w:win.width,h:win.height,popupWidth,popupHeight}:undefined;
    const reply=await post(s,'/pair',{bounds,focusCheck,screenOnly:true,resizeOnRestore:true,protocol:2,browserTools:true,manageWindow:manageWindow===true,allowClose:allowClose===true,
      closeWindow:closeWindow===true,live:true,path:true,scrollMetrics:true,pageRead:true,passages:true,cards:true,textRange:true,indexedText:true,tableRows:true,inlineText:true,patch:true,tree:true,slider:true,frames:s.frames,sameOrigin:s.sameOrigin,background:s.background,code:parts[2],origin:s.origin,family:s.family},win?12500:4000);
    need(!reply.error,'browser_unavailable');
    need((!s.background||reply.protocol===2)&&typeof reply.token==='string'&&Number.isSafeInteger(reply.until),'web_disconnected');
    s.browserTools=reply.browserTools===true;
    s.focusCheck=s.browserTools&&focusCheck&&reply.focusCheck===true;
    s.manageWindow=s.browserTools&&manageWindow===true&&reply.manageWindow===true;
    s.resizeOnRestore=s.manageWindow&&reply.resizeOnRestore===true;
    s.allowClose=s.browserTools&&allowClose===true&&reply.allowClose===true;
    s.closeWindow=s.browserTools&&closeWindow===true&&reply.closeWindow===true;
    need((!manageWindow||s.manageWindow)&&(!allowClose||s.allowClose)&&(!closeWindow||s.closeWindow),'web_disconnected');
    s.canShare=reply.live===true;s.cards=reply.cards===true;s.textRange=reply.textRange===true;s.passages=reply.passages===true;s.tableRows=reply.tableRows===true;s.inlineText=reply.inlineText===true;
    s.token=reply.token;s.until=Math.min(Date.now()+900000,reply.until);
    need(!s.sameOrigin||reply.sameOrigin===true,'web_disconnected');
    need(!s.frames||reply.frames===true,'web_disconnected');
    await verify(s);
    await chrome.action.setBadgeText({tabId:s.id,text:'ON'});
    void poll(s);
  }catch(e){await stop(s);throw e;}
}

const leave=id=>{if(current?.id===id&&!current.ending)void stop(current);};
function navigate(e,phase){
  const s=current;
  if(e.frameId!==0||!s||s.id!==e.tabId)return;
  if(!s.sameOrigin||!s.token||s.live?.opening||s.pressing||!sameOriginUrl(e.url,s.origin)){
    void stop(s);
    return;
  }
  s.view=null;
  s.revision++;
  if(phase==='start'){
    s.changing=true;
    return;
  }
  if(!e.documentId||e.documentLifecycle!=='active'||phase==='state'&&(s.doc!==e.documentId||s.changing)){
    void stop(s);
    return;
  }
  s.url=e.url;
  s.doc=e.documentId;
  s.changing=false;
  s.captureBlocked=false;
}
chrome.webNavigation.onBeforeNavigate.addListener(e=>navigate(e,'start'));
chrome.webNavigation.onCommitted.addListener(e=>navigate(e,'commit'));
chrome.webNavigation.onHistoryStateUpdated.addListener(e=>navigate(e,'state'));
chrome.webNavigation.onReferenceFragmentUpdated.addListener(e=>navigate(e,'state'));
chrome.webNavigation.onErrorOccurred.addListener(e=>{if(e.frameId===0)leave(e.tabId);});
chrome.tabs.onActivated.addListener(e=>{
  const s=current;
  if(!s||s.windowId!==e.windowId||s.ending)return;
  if(!s.background){if(e.tabId!==s.id)void stop(s);return;}
  if(!s.browserTools)return;
  s.reselected=e.tabId===s.id;
  // Latch a mid-action return even when the user switches away again
  // before the next asynchronous focus check. Releases deliberately use verify().
  if(s.reselected&&(s.delivering||s.working))s.interrupted=true;
});
chrome.tabs.onRemoved.addListener((id,info)=>{
  if(current?.id===id&&current.ending){
    current.removed=true;
    current.windowClosing=info.isWindowClosing;
  }
  else leave(id);
});
chrome.tabs.onDetached.addListener(leave);
chrome.tabs.onReplaced.addListener((_next,old)=>leave(old));
chrome.tabs.onUpdated.addListener((id,change)=>{
  const s=current;
  if(!s||id!==s.id)return;
  // Loading a subframe can make the whole tab report loading. In single-page
  // mode re-check the original main document, never adopt a new one. Top-level
  // webNavigation events still revoke this grant even on a same-URL reload.
  const recheck=s.frames&&!s.sameOrigin&&change.status==='loading';
  if(change.discarded||change.frozen&&!s.sameOrigin||change.url&&(!sameOriginUrl(change.url,s.origin)||!s.sameOrigin&&change.url!==s.url)||
    change.status==='loading'&&(!s.sameOrigin&&!recheck||s.live?.opening||s.pressing)){void stop(s);return;}
  if(change.frozen||change.status==='loading'||change.url&&s.url!==change.url){s.view=null;s.revision++;}
  if(change.frozen||recheck){
    // A page entering the back/forward cache can send frozen:true after
    // the replacement document has committed. Confirm the current tab.
    const doc=s.doc,url=s.url;
    void Promise.all([chrome.tabs.get(id),chrome.webNavigation.getFrame({tabId:id,frameId:0})]).then(([tab,frame])=>{
      if(tab.frozen||tab.discarded||tab.windowId!==s.windowId||tab.incognito||tab.pendingUrl||
         tab.url!==url||frame?.documentId!==doc||frame.url!==url||frame.documentLifecycle!=='active')void stop(s);
    },()=>void stop(s));
  }
});
chrome.debugger.onDetach.addListener(source=>{if(current?.attached)leave(source.tabId);});
chrome.runtime.onMessage.addListener((message,sender,respond)=>{
  if(sender.id!==chrome.runtime.id||sender.url!==chrome.runtime.getURL('popup.html'))return;
  (async()=>{
    if(message.op==='connect'){
      const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
      need(message.tabId===tab?.id&&message.url===tab.url,'web_changed');
      await connect(tab,message);
    }else if(message.op==='share'){
      const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
      need(current?.id===tab?.id&&message.tabId===tab?.id&&message.url===tab.url,'web_changed');
      await enableShare(current);
    }else if(message.op==='stop')await stop(current);
    return {connected:!!current?.token,background:!!current?.background,sameOrigin:!!current?.sameOrigin,frames:!!current?.frames,nested:!!current?.nested,
      focusCheck:!!current?.focusCheck,manageWindow:!!current?.manageWindow,allowClose:!!current?.allowClose,closeWindow:!!current?.closeWindow,
      tabId:current?.id,canShare:!!current?.canShare,sharing:!!current?.live?.ready,opening:!!current?.live?.opening,
      origin:current?.origin,until:current?.until};
  })().then(respond,e=>respond({error:/^[a-z_]{1,40}$/.test(e.message)?e.message:'web_disconnected'}));
  return true;
});

importScripts('share.js');
