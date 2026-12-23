'use strict';

// Offscreen document. One authorized tab, video only. Never record, play,
// persist, or send to a network. Drop the track if its owner goes away.
let session,started=false;
const close=()=>{
  const old=session;
  session=null;
  clearTimeout(old?.timer);
  old?.stream?.getTracks().forEach(track=>track.stop());
};
function expire(){
  const prev=session;
  close();
  if(prev)chrome.runtime.sendMessage({op:'shareEnded',owner:prev.owner}).catch(()=>{});
}
function alive(s){
  if(!s||s!==session||Date.now()>=s.until)throw Error('inactive');
}
function pulse(s){
  alive(s);
  clearTimeout(s.timer);
  s.timer=setTimeout(expire,Math.min(24000,s.until-Date.now()));
}
function current(s){
  alive(s);
  if(s.track?.readyState!=='live'||s.track.muted)throw Error('inactive');
}
// This is a detached canvas in the extension's offscreen document. An
// asynchronous PNG conversion can sit idle for ~1s in a hidden Chromium
// document. Encode just the proven, size-bounded clean frame, synchronously.
function encode(canvas,downsize=true){
  const url=canvas.toDataURL('image/png');
  const head='data:image/png;base64,';
  const length=url.length-head.length;
  if(!url.startsWith(head)||length<44||length%4)throw Error('frame');
  if(length<=12*1024*1024)return url.slice(head.length);
  // Highly detailed 4K content can exceed the local pipe budget. Downsample
  // the proven clean bitmap once, never grab a replacement without a proof.
  const scale=Math.sqrt(2100000/(canvas.width*canvas.height));
  if(!downsize||!(scale>0&&scale<1))throw Error('frame');
  const small=document.createElement('canvas');
  small.width=Math.round(canvas.width*scale);small.height=Math.round(canvas.height*scale);
  try{
    const ctx=small.getContext('2d',{alpha:false});
    ctx.imageSmoothingQuality='high';
    ctx.drawImage(canvas,0,0,small.width,small.height);
    return encode(small,false);
  }finally{small.width=small.height=1;}
}
// grabFrame can outlive the worker's RPC timeout on a hidden, idle tab.
// Free the proof slot before then. Never inspect a late bitmap, and bound
// outstanding OS requests even on a track which has stopped producing frames.
function grab(s,camera,deadline){
  if(s.inFlight>=2)throw Error('busy');
  const request=camera.grabFrame();
  s.inFlight++;
  return new Promise((resolve,reject)=>{
    let expired=false;
    const timer=setTimeout(()=>{
      expired=true;
      reject(Error('frame'));
    },Math.max(0,deadline-performance.now()));
    request.then(bitmap=>{
      clearTimeout(timer);
      s.inFlight--;
      if(expired||performance.now()>=deadline||s!==session){
        bitmap.close();
        reject(Error('frame'));
      }else resolve(bitmap);
    },()=>{
      clearTimeout(timer);
      s.inFlight--;
      reject(Error('frame'));
    });
  });
}
async function readFrame(s,proof,markers,clear){
  current(s);
  const camera=new ImageCapture(s.track);
  const deadline=performance.now()+1150;
  for(let i=0;i<7&&performance.now()<deadline;i++){
    const bitmap=await grab(s,camera,deadline);
    let canvas;
    try{
      current(s);
      const {width:w,height:h}=bitmap;
      // Chromium rounds the scaled video to even pixels. Never mix sizes
      // across a challenge, stretch a frame, or raise the original pixel cap.
      if(w<96||h<96||w>s.w+4||h>s.h+4||w*h>8500000)throw Error('geometry');
      if(proof.width&&(proof.width!==w||proof.height!==h))throw Error('geometry');
      if(Math.abs(w*proof.h-h*proof.w)>2*(proof.w+proof.h))continue;
      // Read only the corner on both proof passes. No page code or page
      // canvas participates in the verification or the encoding.
      canvas=document.createElement('canvas');
      canvas.width=clear?w:10;
      canvas.height=clear?h:10;
      const g=canvas.getContext('2d',{alpha:false,willReadFrequently:true});
      g.drawImage(bitmap,0,0);
      // Color tolerance accounts for YUV conversion. An old frame, including
      // one still containing the debugger overlay, is never handed to the model.
      const pixels=g.getImageData(2,2,6,6).data;
      const counts=markers.map(rgb=>{
        let count=0;
        for(let at=0;at<pixels.length;at+=4){
          if(rgb.every((v,j)=>Math.abs(pixels[at+j]-v)<=16))count++;
        }
        return count;
      });
      // A stray similar-colored pixel on the actual page is not an overlay.
      if(clear?counts.some(n=>n>=10):counts[0]<32)continue;
      if(!clear){
        proof.width=w;proof.height=h;
        return {matched:true};
      }
      const data=encode(canvas);
      current(s);
      return {data};
    }finally{
      bitmap.close();
      if(canvas)canvas.width=canvas.height=1;
    }
  }
  throw Error('frame');
}
async function receive(m){
  if(typeof m.owner!=='string'||!/^[-0-9a-f]{36}$/.test(m.owner))throw Error('invalid');
  if(m.op==='open'){
    if(started)throw Error('busy');
    if(![m.w,m.h].every(v=>Number.isInteger(v)&&v>=96&&v<=3840)||
       !Number.isSafeInteger(m.until)||m.until>Date.now()+900000)throw Error('invalid');
    if(typeof m.stream!=='string'||!m.stream||m.w*m.h>8500000||m.until<=Date.now())throw Error('invalid');
    started=true;
    const s=session={owner:m.owner,until:m.until,w:m.w,h:m.h,inFlight:0};
    pulse(s);
    // A rigid size letterboxes the shared page after a window resize. Allow
    // the same track to fit the viewport inside its original capture budget.
    const video={mandatory:{chromeMediaSource:'tab',chromeMediaSourceId:m.stream,
      minWidth:96,maxWidth:s.w,minHeight:96,maxHeight:s.h,minFrameRate:8,maxFrameRate:12}};
    const stream=await navigator.mediaDevices.getUserMedia({audio:false,video});
    try{
      alive(s);
      const [track]=stream.getVideoTracks();
      if(!track||stream.getTracks().length!==1||track.readyState!=='live')throw Error('inactive');
      s.stream=stream;s.track=track;
      track.onended=()=>{if(s===session)expire();};
      return {ready:true};
    }catch(e){stream.getTracks().forEach(t=>t.stop());throw e;}
  }
  const s=session;
  if(!s||s.owner!==m.owner)throw Error('invalid');
  if(m.op==='end'){close();return {closed:true};}
  pulse(s);
  if(m.op==='pulse')return {ready:s.track?.readyState==='live'};
  if(m.op!=='frame'||s.busy||!Array.isArray(m.rgb)||m.rgb.length!==3||
     !m.rgb.every(v=>Number.isInteger(v)&&v>=0&&v<=255))throw Error('invalid');
  s.busy=true;
  const old=s.proof;
  s.proof=null;
  try{
    const {w,h}=m.viewport||{};
    if(![w,h].every(v=>Number.isInteger(v)&&v>=128&&v<=8192)||
       (m.phase!=='first'&&(w!==old?.w||h!==old?.h)))throw Error('geometry');
    // Do not encode even one frame until two different markers have been
    // seen in order on this track. A proof cannot be replayed.
    if(m.phase==='clean'){
      if(old?.colors.length!==2||Date.now()-old.at>5200||
          !m.rgb.every((v,i)=>v===old.colors[1][i]))throw Error('missing');
      return await readFrame(s,old,old.colors,true);
    }
    if(m.phase==='first')s.proof={at:Date.now(),colors:[],w,h};
    else if(m.phase==='second'&&old?.colors.length===1&&Date.now()-old.at<3600&&
            m.rgb.some((v,i)=>Math.abs(v-old.colors[0][i])>=64))s.proof=old;
    else throw Error('missing');
    const result=await readFrame(s,s.proof,[m.rgb],false);
    s.proof.colors.push(m.rgb);
    return result;
  }catch(error){s.proof=null;throw error;}
  finally{s.busy=false;}
}
chrome.runtime.onMessage.addListener((m,sender,reply)=>{
  if(m?.route!=='tab-surface'||sender.id!==chrome.runtime.id||sender.tab||
     sender.url&&sender.url!==chrome.runtime.getURL('worker.js'))return;
  receive(m).then(reply,()=>reply({error:true}));
  return true;
});
addEventListener('pagehide',close);
