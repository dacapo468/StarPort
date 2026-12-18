import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {lstat,realpath,mkdir,mkdtemp,open,rename,unlink,rmdir,writeFile,readdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const script=fileURLToPath(new URL('./windows.ps1',import.meta.url));
const powershell=join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
const power=['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script];
const run=promisify(execFile);
export const DRIVER_VERSION='0.76.7';
const release='https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.76.7/cua-driver-rs-0.76.7-windows-x86_64-binary.zip';
const archiveHash='56dd30a79899235662e46a2d4f7f01339921391a97fa405c92775e8c75546824';
const files={
  'cua-driver.exe':'193211c73af65971930adb3eabf4a74b5445a9438af0966897caa5bd1ed7804e',
  'cua-driver-uia.exe':'242c7574225fa5640d88d4174fc432ee900c992a389b7df27a0054a89332f514',
};
const packageFiles=[...Object.keys(files),'LICENSE.txt'];
const lower=path=>resolve(path).toLowerCase();
const missing=error=>error?.code==='ENOENT';
export const driverError=code=>Object.assign(new Error(code),{code,status:409});
function allowedWindows(){
  if(process.platform!=='win32'||process.arch!=='x64')throw driverError('windows_x64_required');
}

async function directPath(path,directory){
  const info=await lstat(path);
  if(info.isSymbolicLink()||(directory?!info.isDirectory():!info.isFile()||info.nlink!==1)||
    lower(await realpath(path))!==lower(path))throw driverError('unsafe_path');
}
async function hash(path){
  const output=createHash('sha256');
  for await(const bytes of createReadStream(path))output.update(bytes);
  return output.digest('hex');
}

export function driverFiles(root){
  const installed=join(root,'driver-'+DRIVER_VERSION);
  async function verified(){
    await directPath(root,true);
    await directPath(installed,true);
    for(const [name,digest] of Object.entries(files)){
      const path=join(installed,name);
      await directPath(path,false);
      if(await hash(path)!==digest)throw driverError('driver_integrity');
    }
    return join(installed,'cua-driver.exe');
  }
  async function remove(path,names){
    try{await directPath(path,true);}
    catch(error){if(missing(error))return;throw error;}
    for(const name of names){
      const file=join(path,name);
      try{await directPath(file,false);}
      catch(error){if(missing(error))continue;throw error;}
      await unlink(file);
    }
    await rmdir(path);
  }
  async function clearTree(base){
    const entries=[];
    try{await directPath(base,true);}
    catch(error){if(missing(error))return;throw error;}
    async function collect(path,depth){
      if(depth>12||entries.length>3000)throw driverError('unsafe_path');
      await directPath(path,true);
      for(const entry of await readdir(path,{withFileTypes:true})){
        const child=join(path,entry.name);
        if(entry.isDirectory())await collect(child,depth+1);
        else{
          await directPath(child,false);
          entries.push({path:child,directory:false});
          if(entries.length>3000)throw driverError('unsafe_path');
        }
      }
      entries.push({path,directory:true});
    }
    await collect(base,0);
    for(const entry of entries){
      await directPath(entry.path,entry.directory);
      await (entry.directory?rmdir:unlink)(entry.path);
    }
  }
  return {
    verified,
    async clear(){
      await directPath(root,true);
      for(const name of await readdir(root))if(/^download-[a-zA-Z0-9]{6}$/.test(name))await clearTree(join(root,name));
      await clearTree(join(root,'runtime'));
      await remove(installed,packageFiles);
    },
    async install(signal){
      allowedWindows();
      try{await verified();return;}
      catch(error){if(!missing(error))throw error;}
      await directPath(root,true);
      const stage=await mkdtemp(join(root,'download-'));
      const archive=join(stage,'release.zip'),candidate=join(stage,'stage');
      try{
        await directPath(stage,true);
        const response=await fetch(release,{signal:AbortSignal.any([signal,AbortSignal.timeout(95000)])});
        if(!response.ok||!response.body)throw driverError('download_failed');
        const file=await open(archive,'wx');
        const digest=createHash('sha256');let size=0;
        try{
          for await(const bytes of response.body){
            signal.throwIfAborted();
            if((size+=bytes.length)>40*1024*1024)throw driverError('download_too_large');
            digest.update(bytes);
            await file.writeFile(bytes);
          }
        }finally{await file.close();}
        if(digest.digest('hex')!==archiveHash)throw driverError('archive_integrity');
        await mkdir(candidate);
        await run(powershell,[...power,'-Archive',archive,'-Destination',candidate],
          {windowsHide:true,signal,timeout:15000});
        for(const [name,digest] of Object.entries(files)){
          const path=join(candidate,name);
          await directPath(path,false);
          if(await hash(path)!==digest)throw driverError('driver_integrity');
        }
        await writeFile(join(candidate,'LICENSE.txt'),MIT,{flag:'wx'});
        signal.throwIfAborted();
        await rename(candidate,installed);
      }finally{
        await remove(candidate,packageFiles);
        await remove(stage,['release.zip']);
      }
    },
  };
}

const MIT=`Cua Driver 0.76.7 (https://github.com/trycua/cua)
MIT License

Copyright (c) 2025 Cua AI, Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

function pipe(command,args,{env,max=128000}={}){
  const child=spawn(command,args,{windowsHide:true,env,stdio:['pipe','pipe','ignore']});
  const pending=new Map();
  let seq=0,buffer=Buffer.alloc(0),ended=false;
  const exit=new Promise(done=>{
    child.once('exit',done);
    child.once('error',done);
  });
  const fail=()=>{
    ended=true;
    for(const call of pending.values()){clearTimeout(call.timer);call.reject(driverError('process_closed'));}
    pending.clear();
  };
  child.on('error',fail);
  child.stdin.on('error',fail);
  child.once('close',fail);
  child.stdout.on('data',bytes=>{
    if(ended)return;
    buffer=Buffer.concat([buffer,bytes]);
    let index;
    while((index=buffer.indexOf(10))!==-1&&index<=max){
      let message;
      try{message=JSON.parse(buffer.subarray(0,index).toString('utf8'));}catch{}
      buffer=buffer.subarray(index+1);
      const call=pending.get(message?.id);
      if(!call)continue;
      pending.delete(message.id);clearTimeout(call.timer);
      if(message.error)call.reject(driverError('process_error'));
      else call.resolve(Object.hasOwn(message,'result')?message.result:message.data);
    }
    if(buffer.length>max){fail();child.stdin.end();}
  });
  const send=message=>child.stdin.write(JSON.stringify(message)+'\n');
  return {child,exit,send,request(message,ms=7500){
    if(ended)return Promise.reject(driverError('process_closed'));
    const id=++seq;
    return new Promise((resolve,reject)=>{
      let error;
      const timer=setTimeout(()=>{pending.delete(id);reject(driverError('process_timeout'));},ms);
      pending.set(id,{resolve,reject,timer});
      try{send({...message,id});}catch(caught){error=caught;}
      if(error){pending.delete(id);clearTimeout(timer);reject(driverError('process_closed'));}
    });
  },close(){fail();child.stdin.end();}};
}

export function windowsDriver(root,packageManager,{openPipe=pipe}={}){
  let helper,jobHelper,driver,start,stopping,last,recovery;
  const windows=()=>{
    allowedWindows();
    return helper??=openPipe(powershell,power);
  };
  const native=(command,args={})=>windows().request({command,...args},command==='list'?18000:7500);
  const job=(command,args={},timeout=6000)=>(jobHelper??=openPipe(powershell,power)).request({command,...args},timeout);
  async function closeHelper(instance){
    if(!instance)return;
    instance.close();
    if(!await Promise.race([instance.exit.then(()=>true),delay(1000).then(()=>false)])){
      instance.child.kill();
      if(!await Promise.race([instance.exit.then(()=>true),delay(700).then(()=>false)]))throw driverError('process_still_running');
    }
  }
  async function closeJob(){
    const instance=jobHelper;
    jobHelper=null;
    try{await closeHelper(instance);}
    catch(error){jobHelper??=instance;throw error;}
  }
  async function closeReader(){
    const instance=helper;
    helper=null;
    try{await closeHelper(instance);}
    catch(error){helper??=instance;throw error;}
  }
  async function get(guard){
    guard();
    if(stopping||recovery)throw driverError('driver_stopping');
    if(driver)return driver;
    if(start)return start;
    const checkpoint=()=>{guard();if(stopping||recovery)throw driverError('driver_stopping');};
    start=(async()=>{
      const executable=await packageManager.verified();
      checkpoint();
      const home=join(root,'runtime');
      await mkdir(home,{recursive:true});await directPath(home,true);
      checkpoint();
      const env={...process.env,HOME:home,XDG_CONFIG_HOME:home,XDG_CACHE_HOME:home,XDG_STATE_HOME:home,XDG_DATA_HOME:home,XDG_RUNTIME_DIR:home,
        CUA_DRIVER_RS_HOME:home,DO_NOT_TRACK:'1',CUA_DRIVER_TELEMETRY:'0',CUA_DRIVER_NO_UPDATE_CHECK:'1'};
      const instance=driver=openPipe(executable,['mcp','--direct'],{env,max:14*1024*1024});
      try{
        await job('attach',{pid:instance.child.pid},12000);
        checkpoint();
        await instance.request({jsonrpc:'2.0',method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},
          clientInfo:{name:'starport',version:'1'}}});
        checkpoint();
        instance.send({jsonrpc:'2.0',method:'notifications/initialized'});
        return instance;
      }catch(error){
        instance.close();instance.child.kill();
        if(driver===instance){driver=null;await closeJob();}
        throw error;
      }
    })().finally(()=>{start=null;});
    return start;
  }
  const stop=()=>{
    if(stopping)return stopping;
    const instance=driver,previous=last;
    driver=null;
    instance?.close();
    stopping=(async()=>{
      try{
        await start?.catch(()=>{});
        if(instance&&!await Promise.race([instance.exit.then(()=>true),delay(1800).then(()=>false)])){
          // The pending tool can clear last before the original process exits.
          recovery??=previous;
          driver=instance;
          await job('kill',{},400).catch(closeJob);
          if(!await Promise.race([instance.exit.then(()=>true),delay(700).then(()=>false)])){
            throw driverError('process_still_running');
          }
          driver=null;
        }
        if(recovery){
          if(!await job('restore',{identity:recovery},4000))throw driverError('restore_unconfirmed');
          recovery=null;
        }
      }finally{
        const results=await Promise.allSettled([closeReader(),closeJob()]);
        const failure=results.find(result=>result.status==='rejected');
        if(failure)throw failure.reason;
      }
    })().finally(()=>{stopping=null;});
    return stopping;
  };
  return {native,stop,dispose:stop,async warmup(guard){await get(guard);},async call(name,args,identity,guard,verify){
    const instance=await get(guard);
    const current=await verify();
    guard();
    last=['click','set_value','type_text'].includes(name)?current??identity:null;
    try{return await instance.request({jsonrpc:'2.0',method:'tools/call',params:{name,arguments:args}},8500);}
    catch(error){await stop();throw error;}
    finally{last=null;}
  }};
}
