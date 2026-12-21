// Test-only Electron renderer. Launch through tests/maa-windows.test.mjs.
const {app,BrowserWindow}=require('electron');
const {basename,join}=require('node:path');
const {tmpdir}=require('node:os');
const {existsSync}=require('node:fs');
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-background-networking');
const dir=process.env.STARPORT_TEST_PROFILE;
if(!dir||!/^starport-maa-electron-\w{6}$/.test(basename(dir))||join(tmpdir(),basename(dir))!==dir)
  throw new Error('Start the isolated Electron test harness.');
app.setPath('userData',dir);
let target,cover,activated=false,restores=0;
const probe=process.argv.includes('--test-iconic-ui');
const overlay=process.argv.includes('--test-client-title');
function output(row){console.log('Fixture '+JSON.stringify(row));}
app.whenReady().then(async()=>{
  const make=(delta,title)=>{
    const win=new BrowserWindow({show:false,width:500+delta*2,height:335+delta*2,x:110-delta,y:120-delta,title,
      ...(overlay&&!delta?{titleBarStyle:'hidden',titleBarOverlay:true}:{}),
      webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,devTools:false,partition:'fixture'}});
    win.removeMenu();
    win.on('focus',()=>{activated=true;});
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    win.webContents.on('will-navigate',e=>e.preventDefault());
    win.on('page-title-updated',e=>e.preventDefault());
    return win;
  };
  target=make(0,'Maa Electron scroll');
  cover=make(12,'Maa shield');
  target.on('restore',()=>{restores++;});
  if(probe)target.once('minimize',()=>output({minimized:true}));
  const extra=`
    <button id="update">Update</button><button id="pause">Busy</button>
    <input aria-label="Draft" id="draft">
    <script>
      const draft=document.getElementById("draft");
      draft.oninput=()=>{
        if(${overlay})draft.className="has-input";
        console.log("state "+JSON.stringify({input:draft.value}));
      };
      document.getElementById("update").onclick=()=>{
        if(${overlay})draft.setAttribute("aria-label","Other");
        else draft.value="Already occupied";
        console.log("state "+JSON.stringify({updated:true}));
      };
      document.getElementById("pause").onclick=()=>{
        console.log("state "+JSON.stringify({busy:true}));
        const until=performance.now()+5300;
        while(performance.now()<until){}
        console.log("state "+JSON.stringify({resumed:true}));
      };
      let old=0;
      setInterval(()=>{
        const n=document.querySelector("ul").scrollTop;
        if(n!==old){
          old=n;
          console.log("state "+JSON.stringify({top:[document.visibilityState,n]}));
        }
      },120);
    </script>`;
  const page='<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'">'+
    (overlay?'<style>body{padding-top:36px}#draft{position:fixed;left:18px;bottom:1px}</style>':'')+
    (probe?extra:'')+
    '<ul aria-label="List" style="height:125px;overflow:auto">'+
    Array.from({length:110},(_,i)=>'<li style="height:31px">Row '+i+'</li>').join('')+'</ul>'+
    '<script>const el=document.querySelector("ul");el.onscroll=()=>console.log("scroll "+el.scrollTop)</script>';
  target.webContents.on('console-message',e=>{
    if(probe&&e.message.startsWith('state '))output(JSON.parse(e.message.slice(6)));
    if(/^scroll [0-9.]+$/.test(e.message))output({offset:Number(e.message.slice(7))});
  });
  await target.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(page));
  await cover.loadURL('data:text/plain,Shield');
  target.setTitle('Maa Electron scroll');cover.setTitle('Maa shield');
  target.showInactive();cover.showInactive();
  output({hwnd:Number(target.getNativeWindowHandle().readBigUInt64LE())});
  const timer=setInterval(()=>{
    if(existsSync(join(dir,'finish.test'))){
      clearInterval(timer);
      output({activated,restores});
      app.quit();
    }
  },60);
}).catch(()=>app.exit(1));
setTimeout(()=>app.exit(2),80000).unref();
