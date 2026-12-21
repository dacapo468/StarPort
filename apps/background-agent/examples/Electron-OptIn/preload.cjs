'use strict';
// Sandboxed preload. Bundle this with your own preload, if any. The page
// gets no new JS API. The marker carries no authorization or user input.
(()=>{
  const {ipcRenderer}=require('electron');
  const id='wba-live-v1';
  let marker,current;
  if(!process.isMainFrame||!process.contextIsolated||!process.sandboxed)return;
  ipcRenderer.on('windows-background:live-v1',(_event,key,at)=>{
    if(window.top!==window||window.location.protocol!=='file:'||!document.body||
       typeof key!=='string'||!/^[0-9a-f]{24}$/.test(key)||!Number.isSafeInteger(at))return;
    if(at===0){
      if(current===key){marker?.remove();marker=null;current=null;}
      return;
    }
    if(Math.abs(Date.now()-at)>1200)return;
    if(!marker){
      if(document.getElementById(id))return;
      marker=document.createElement('span');
      marker.id=id;current=key;
      marker.setAttribute('role','group');
      marker.setAttribute('aria-live','off');
      marker.style.cssText='position:fixed;top:0;left:0;width:1px;height:1px;pointer-events:none;overflow:hidden';
      document.body.appendChild(marker);
    }
    if(current===key&&marker.isConnected)marker.setAttribute('aria-label','WB1-'+key+'-'+at);
  });
})();
