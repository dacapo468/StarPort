'use strict';
// Optional main-process helper for an application you build. No input,
// remote endpoints, command handlers or changes to global accessibility.
const {randomBytes}=require('node:crypto');
const {isAbsolute,resolve}=require('node:path');
const {pathToFileURL}=require('node:url');
const active=new WeakSet();
const prefix='[WBA Live ';
const channel='windows-background:live-v1';
function enable(win,{file,ttlMs=300000}={}){
  if(process.platform!=='win32'||!win||win.isDestroyed()||active.has(win)||
     !Number.isSafeInteger(ttlMs)||ttlMs<5000||ttlMs>900000||typeof file!=='string'||!isAbsolute(file))
    throw new Error('Expected a new Windows session for an absolute local file.');
  const entry=pathToFileURL(resolve(file)).href;
  const wc=win.webContents;
  const original=win.getTitle();
  const session=randomBytes(12).toString('hex');
  const title=prefix+session.slice(0,8)+'] '+original;
  const valid=()=>{
    if(win.isDestroyed()||wc.isDestroyed()||win.webContents!==wc||wc.getURL()!==entry||
       wc.isLoadingMainFrame()||wc.mainFrame.url!==entry||wc.mainFrame.frames.length!==0)return false;
    const prefs=wc.getLastWebPreferences?.();
    return prefs?.contextIsolation===true&&prefs.sandbox===true&&!prefs.nodeIntegration&&
      !prefs.nodeIntegrationInSubFrames&&!prefs.webviewTag&&prefs.webSecurity!==false&&
      !prefs.allowRunningInsecureContent;
  };
  if(!valid()||win.isMinimized()||!win.isVisible()||!original.trim()||title.length>500||original.startsWith(prefix))
    throw new Error('Select a loaded, visible, sandboxed local page with no subframes.');
  const started=Date.now();
  let timer,expiry,stopped=false,pending=false;
  const bindings=[[win,'closed'],[wc,'did-start-navigation'],[wc,'frame-created'],[wc,'destroyed'],[wc,'render-process-gone']];
  function stop(){
    if(stopped)return;
    stopped=true;
    clearInterval(timer);clearTimeout(expiry);
    active.delete(win);
    for(const [source,event] of bindings)source.removeListener(event,stop);
    try{if(!win.isDestroyed()&&win.getTitle()===title)win.setTitle(original);}catch{}
    try{if(!wc.isDestroyed()&&wc.getURL()===entry)wc.send(channel,session,0);}catch{}
  }
  async function tick(){
    if(stopped)return;
    try{
      const now=Date.now();
      if(now<started||now-started>=ttlMs||!valid()||win.getTitle()!==title)return stop();
      if(pending)return;
      wc.send(channel,session,now);
      if(win.isMinimized()){
        // Request one CSS pixel to advance the app's hidden layout. Discard
        // the result locally. No image is stored or sent to the agent.
        pending=true;
        await wc.capturePage({x:0,y:0,width:1,height:1},{stayHidden:true,stayAwake:false});
        pending=false;
      }
    }catch{stop();}
  }
  active.add(win);
  try{
    for(const [source,event] of bindings)source.on(event,stop);
    win.setTitle(title);
    if(stopped||win.getTitle()!==title)throw new Error('Live window indicator unavailable.');
    timer=setInterval(tick,175);
    expiry=setTimeout(stop,ttlMs);
    void tick();
    return stop;
  }catch(error){stop();throw error;}
}
module.exports={enable};
