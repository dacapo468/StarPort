'use strict';

// "Share" can only originate from the extension popup. It is unavailable
// until the owner of the local MCP session has granted image access.
let documentLease;
const livePage=chrome.runtime.getURL('live.html');
function liveMessage(s,op,payload={},ms=2000){
  const owner=s.live?.owner;
  need(owner,'web_disconnected');
  return Promise.race([
    chrome.runtime.sendMessage({route:'tab-surface',owner,op,...payload}),
    sleep(ms).then(()=>({error:true})),
  ]);
}
async function endShare(s){
  if(!s.live)return;
  const live=s.live;
  live.closed=true;
  try{await live.acquiring;}catch{}
  if(live.document&&documentLease===live){
    try{await liveMessage(s,'end',{},350);}catch{}
    if(documentLease===live)await chrome.offscreen.closeDocument().catch(()=>{});
  }
  if(documentLease===live)documentLease=null;
  s.live=null;
}
async function present(s){
  const [tab,win]=await Promise.all([verify(s),chrome.windows.get(s.windowId)]);
  need(tab.active&&win.state!=='minimized'&&current===s,'live_visible');
}
// Layout uses rounded CSS pixels. Tab capture follows the viewport in DIPs.
// Compare both measurements even if the page was zoomed before sharing.
function surfaceSize(dims,zoom,tab){
  if(!Number.isFinite(zoom)||zoom<.25||zoom>5||dims.scale!==1||
     ![dims.w,dims.h].every(v=>Number.isInteger(v)&&v>0&&v<=32768))return;
  const w=tab.width??Math.round(dims.w*zoom),h=tab.height??Math.round(dims.h*zoom);
  const tolerance=Math.max(1,zoom);
  if([w,h].every(v=>Number.isInteger(v)&&v>=128&&v<=8192)&&
     Math.abs(w-dims.w*zoom)<=tolerance&&Math.abs(h-dims.h*zoom)<=tolerance)return {w,h};
}
async function originSize(s,view){
  const [dims,zoom,tab]=await Promise.all([page(s,'dimensions'),chrome.tabs.getZoom(s.id),verify(s)]);
  if(view&&(dims.w!==view.width||dims.h!==view.height))return;
  return surfaceSize(dims,zoom,tab);
}
async function enableShare(s){
  need(s?.token&&s.canShare&&!s.live&&!s.working,'live_busy');
  await present(s);
  const approval=await post(s,'/surface',{},2000);
  need(approval.ready===true,'live_grant');
  need(current===s&&!s.working&&!s.live,'live_busy');
  const live=s.live={owner:crypto.randomUUID(),opening:true};
  try{
    await present(s);
    await chrome.action.setBadgeText({text:'...',tabId:s.id});
    await attach(s);
    await present(s);
    const size=await originSize(s);
    need(size&&size.w<=3840&&size.h<=3840&&size.w*size.h<=8500000,'live_size');
    const {w,h}=size;
    const pages=await chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT']});
    need(current===s&&!live.closed&&!documentLease,'live_busy');
    documentLease=live;
    if(pages.length){
      need(pages.length===1&&pages[0].documentUrl===livePage,'live_busy');
      await chrome.offscreen.closeDocument();
    }
    need(current===s&&!live.closed);
    live.acquiring=chrome.offscreen.createDocument({url:'live.html',reasons:['USER_MEDIA'],
      justification:'在用户开启后台画面后，仅在获批的查看请求到来时读取所选标签页。'}).then(()=>{live.document=true;});
    await live.acquiring;
    need(!live.closed);
    await present(s);
    need(current===s&&!live.closed);
    // Starting tab capture while already minimized can restore the window.
    // Never re-open a stream implicitly, even after resize, failure or expiry.
    const stream=await chrome.tabCapture.getMediaStreamId({targetTabId:s.id});
    need(current===s&&!live.closed&&stream);
    const state=await liveMessage(s,'open',{stream,w,h,until:s.until},4200);
    need(current===s&&!live.closed&&state?.ready,'live_failed');
    await verify(s);
    const ack=await post(s,'/surface',{started:true},2000);
    need(ack.ready&&current===s&&!live.closed,'live_failed');
    Object.assign(live,{opening:false,ready:true});
    await chrome.action.setBadgeText({text:'LIVE',tabId:s.id});
  }catch{
    await stop(s);
    throw Error('live_failed');
  }
}
async function heartbeat(s){
  if(!s.live?.ready||s.live.closed)return;
  const status=await liveMessage(s,'pulse');
  need(status?.ready&&current===s,'web_disconnected');
}
async function stillHidden(s){
  const [tab,win]=await Promise.all([verify(s),chrome.windows.get(s.windowId)]);
  need(current===s&&s.live?.ready&&!s.live.closed&&(!tab.active||win.state==='minimized'),'web_view_changed');
}
function challenge(){
  // Two distinct random colors. No DOM, page CSS or accessibility tree changes.
  const a=Array.from(crypto.getRandomValues(new Uint8Array(3)),v=>32+v%192);
  return [a,a.map(v=>v<128?v+112:v-112)];
}
async function tabFrame(s,id,view){
  if(s.live?.ready!==true||s.live.closed)return;
  const start=performance.now();
  let shown=false,overlay=false;
  try{
    await stillHidden(s);
    await check(s,id);
    const viewport=await originSize(s,view);
    if(!viewport)return;
    await command(s,'DOM.enable',{});
    await command(s,'Overlay.enable',{});
    overlay=true;
    // Hidden Chromium can serve the previous compositor frame. Demand two
    // new paints in order, then a clean frame from this very same video track.
    // A similarly colored region in the actual page or a missed first
    // compositor paint can reject a valid sequence. Retry with fresh colors.
    for(let attempt=0;attempt<2&&performance.now()-start<2700;attempt++){
      const [first,last]=challenge();
      let complete=true;
      for(const rgb of [first,last]){
        const [r,g,b]=rgb;
        await stillHidden(s);
        shown=true;
        await command(s,'Overlay.highlightRect',{x:0,y:0,width:24,height:24,color:{r,g,b,a:1}});
        const proof=await liveMessage(s,'frame',{rgb,viewport,phase:rgb===first?'first':'second'},1650);
        if(!proof?.matched||performance.now()-start>4150){complete=false;break;}
      }
      await command(s,'Overlay.hideHighlight',{});
      shown=false;
      if(!complete)continue;
      await stillHidden(s);
      await check(s,id);
      const frame=await liveMessage(s,'frame',{rgb:last,viewport,phase:'clean'},1900);
      if(typeof frame?.data!=='string'||performance.now()-start>6000)continue;
      await stillHidden(s);
      await check(s,id);
      return frame.data;
    }
  }finally{
    if(overlay&&current===s&&s.attached){
      // Detach on cleanup errors so that a test mark can never be left behind.
      try{
        if(shown)await chrome.debugger.sendCommand({tabId:s.id},'Overlay.hideHighlight',{});
        await chrome.debugger.sendCommand({tabId:s.id},'Overlay.disable',{});
        await chrome.debugger.sendCommand({tabId:s.id},'DOM.disable',{});
      }catch{await stop(s);}
    }
  }
}
chrome.runtime.onMessage.addListener((m,sender)=>{
  if(m?.op==='shareEnded'&&sender.id===chrome.runtime.id&&sender.url===livePage&&
     current?.live?.owner===m.owner&&m.owner&&!current.ending)void stop(current);
});
