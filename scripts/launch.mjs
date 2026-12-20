import { spawn } from 'node:child_process';
import { mkdirSync,openSync,closeSync,readFileSync,statSync,writeFileSync } from 'node:fs';
import { resolve,join,dirname,basename } from 'node:path';
import { defaultAccountCenter } from './account-config.mjs';
import { acquireRestartLock,canRestart,readHubSnapshot,stopServer,scheduleIdleRestart } from './restart-when-idle.mjs';
import { findMacApp } from './macos-app.mjs';
import { readLocalServices, localServicesEnvironment } from './local-services.mjs';
import { openExternal } from '../src/app-window.mjs';
import { openWindowsWindow, windowProfile } from '../src/window-launcher.mjs';
import { buildWindowsApp,stageInstalledWindowsApp } from './build-windows-app.mjs';
import { coreChangedSince } from '../src/plugins.mjs';
import { choosePort } from './package-ports.mjs';
import { dataDirectory, installedRelease, needsVersionRestart } from '../src/install-layout.mjs';
const root=resolve(import.meta.dirname,'..'),release=installedRelease(root),data=dataDirectory(root);
let port=Number(process.env.HARNESS_HUB_PORT||3210),url=`http://127.0.0.1:${port}`;
const localServices=readLocalServices(root);
Object.assign(process.env,localServicesEnvironment(localServices));
const accountCenter=defaultAccountCenter(root);if(accountCenter)process.env.STARPORT_ACCOUNT_URL=accountCenter;
const desktop=!release&&process.platform==='darwin'&&!process.argv.includes('--no-open')?findMacApp(root,{port}):null;
if(desktop){
  const app=spawn('open',['-a',desktop],{stdio:'inherit'});
  const code=await new Promise((resolve,reject)=>{app.once('error',reject);app.once('exit',resolve);});
  process.exit(code||0);
}
async function packageHealth(candidate){
  try{
    const response=await fetch('http://127.0.0.1:'+candidate+'/health',{signal:AbortSignal.timeout(500),redirect:'error'});
    if(!response.ok)return null;
    const info=await response.json();
    return info.app==='harness-hub'&&info.packaged&&resolve(info.root)===root&&resolve(info.dataDir)===data?info:null;
  }catch{return null;}
}
async function health(){if(release)return packageHealth(port);try{const response=await fetch(url+'/health',{signal:AbortSignal.timeout(1200)});const info=await response.json();if(info.app!=='harness-hub'||resolve(info.root)!==root||(info.dataDir&&resolve(info.dataDir)!==data))throw new Error('端口被其他程序占用，请设置 HARNESS_HUB_PORT');return info;}catch(error){if(error.message.includes('端口'))throw error;return null;}}
// Older servers report no pid or start time; their server.json is written as soon as they listen.
function identity(running){
  if(Number.isSafeInteger(running.pid)&&running.startedAt)return {pid:running.pid,startedAt:running.startedAt};
  try{const file=join(data,'server.json'),saved=JSON.parse(readFileSync(file,'utf8'));if(saved.port===port&&resolve(saved.root)===root&&Number.isSafeInteger(saved.pid))return {pid:saved.pid,startedAt:statSync(file).mtimeMs};}catch{}
  return null;
}
// Reopening Starport only reconnects to the running server, so a server older than the code on disk is
// restarted here. It is never stopped while a conversation or workflow is running.
async function restartIfStale(running){
  const current=identity(running);if(!current||!(release?needsVersionRestart(running.version,release):coreChangedSince(current.startedAt,{root})))return;
  for(let check=0;check<2;check++){
    if(check)await new Promise(resolve=>setTimeout(resolve,1000));
    let snapshot;try{snapshot=await readHubSnapshot(url,root);}catch{return;}
    if(identity(snapshot.health)?.pid!==current.pid)return;
    if(!canRestart(snapshot,root)){scheduleIdleRestart(root,data,port);console.log('星港服务待更新，已安排在所有对话和工作流结束后自动重启；无需反复关闭窗口。');return;}
  }
  try{await stopServer(current.pid,{data,root,port,gracefulOnly:true});}
  catch(error){
    if(error.status!==409)throw error;
    scheduleIdleRestart(root,data,port);
    console.log('星港服务待更新，已安排在所有对话和工作流结束后自动重启；无需反复关闭窗口。');
    return;
  }
  for(let attempt=0;attempt<40&&await health();attempt++)await new Promise(resolve=>setTimeout(resolve,250));
  console.log('已停止旧版本的星港服务。');
}
async function prepare(){
  if(release){
    let config;
    try{config=JSON.parse(readFileSync(join(data,'server.json'),'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
    if(config && await packageHealth(config.port)){
      if(process.env.HARNESS_HUB_PORT&&port!==config.port) throw Error('Starport is already running on port '+config.port+'. Stop it before starting on a different port.');
      port=config.port;
    }else{
      if(config){
        if(!Number.isSafeInteger(config.pid)||config.pid<1)throw Error('Invalid Starport server record.');
        let live=true;
        try{process.kill(config.pid,0);}catch(error){if(error.code!=='ESRCH')throw error;live=false;}
        if(live)throw Error('Another process is still using this Starport data directory. Stop the running Starport instance before starting a new one.');
      }
      let preferred=port;
      if(!process.env.HARNESS_HUB_PORT){
        try{preferred=JSON.parse(readFileSync(join(data,'package-port.json'),'utf8')).port;}catch(error){if(error.code!=='ENOENT')throw error;}
      }
      port=await choosePort({preferred,explicit:!!process.env.HARNESS_HUB_PORT,getHealth:packageHealth});
    }
    url='http://127.0.0.1:'+port;
    process.env.HARNESS_HUB_PORT=String(port);
    process.env.HARNESS_HUB_DATA=data;
  }
  const running=await health();if(running)await restartIfStale(running);
if(!await health()){
  mkdirSync(data,{recursive:true});
  const output=openSync(join(data,'server.log'),'a');
  const child=spawn(process.execPath,[join(root,'src/server.mjs')],{cwd:root,detached:true,stdio:['ignore',output,output],windowsHide:true});child.unref();closeSync(output);
  // Up to a minute: a start that first moves data to a new layout can take longer than usual.
  let ready=false;for(let attempt=0;attempt<240;attempt++){await new Promise(resolve=>setTimeout(resolve,250));if(await health()){ready=true;break;}}
  if(!ready)throw new Error('Starport could not start. See '+join(data,'server.log'));
  }
  if(release)writeFileSync(join(data,'package-port.json'),JSON.stringify({port}),{mode:0o600});
}
if(release){
  mkdirSync(dirname(data),{recursive:true});
  const lock=await acquireRestartLock(dirname(data),{lockName:'.'+basename(data)+'.starport-maintenance.lock'});
  if(!lock)throw Error('Starport startup or maintenance is already in progress. Try again in a moment.');
  // Keep maintenance out until WebView2 acknowledges the window. Otherwise a
  // quick uninstall can stop the server mid-launch and trigger an Edge fallback
  // that still holds the profile when the uninstaller tries to purge it.
  try{await prepare();await openWindow();}finally{await lock();}
}else {await prepare();await openWindow();}
async function openWindow(){
  if(process.argv.includes('--no-open'))return;
  if(process.platform==='win32'){
    let nativeApp;
    try { nativeApp=release?stageInstalledWindowsApp(root):buildWindowsApp(root); }
    catch(error){ console.warn('星港桌面窗口构建失败，尝试浏览器启动。',error.message); }
    const opened=await openWindowsWindow(url,{nativeApp,dataDir:data,profile:windowProfile(data),desktopRoot:root,
      onFallback:release?()=>console.warn('[STARPORT_BROWSER_FALLBACK]'):undefined}).catch(()=>false);
    if(!opened) await openExternal(url);
  }else if(release&&process.platform==='linux'){
    let opened=false;
    for(const browser of ['chromium','chromium-browser','google-chrome','microsoft-edge','brave-browser','brave']){
      const child=spawn(browser,['--user-data-dir='+join(data,'browser-window'),
        '--class=starport',
        ...(process.env.STARPORT_MUTE_ALERTS==='1'?['--mute-audio']:[]),'--app='+url],{stdio:'ignore',detached:true});
      opened=await new Promise(resolve=>{child.once('spawn',()=>resolve(true));child.once('error',()=>resolve(false));});
      if(opened){child.unref();break;}
    }
    if(!opened)await openExternal(url);
  }else await openExternal(url);
}
console.log(url);
