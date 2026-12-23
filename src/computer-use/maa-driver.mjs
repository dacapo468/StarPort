import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {powershell,power,directPath,driverError,allowedWindows} from './maa-runtime.mjs';

function pipe(command,args,{cwd,max=256000}={}){
  const child=spawn(command,args,{windowsHide:true,cwd,stdio:['pipe','pipe','ignore']});
  const pending=new Map();
  let seq=0,size=0,chunks=[],ended=false;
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
    while(bytes.length){
      const nl=bytes.indexOf(10),length=nl===-1?bytes.length:nl;
      if((size+=length)>max){fail();child.stdin.end();return;}
      chunks.push(bytes.subarray(0,length));
      if(nl===-1)return;
      let message;
      try{message=JSON.parse(Buffer.concat(chunks,size).toString('utf8'));}catch{}
      chunks=[];size=0;bytes=bytes.subarray(length+1);
      const call=pending.get(message?.id);
      if(!call)continue;
      pending.delete(message.id);clearTimeout(call.timer);
      if(message.error)call.reject(driverError(/^[a-z_]{1,40}$/.test(message.error)?message.error:'process_error'));
      else call.resolve(message.data);
    }
  });
  const send=message=>child.stdin.write(JSON.stringify(message)+'\n');
  return {child,exit,send,request(message,ms=7500){
    if(ended)return Promise.reject(driverError('process_closed'));
    const id=++seq;
    return new Promise((resolve,reject)=>{
      let error;
      const timer=setTimeout(()=>{pending.delete(id);reject(Object.assign(driverError('process_timeout'),{stage:message.command}));},ms);
      pending.set(id,{resolve,reject,timer});
      try{send({...message,id});}catch(caught){error=caught;}
      if(error){pending.delete(id);clearTimeout(timer);reject(driverError('process_closed'));}
    });
  },close(){fail();child.stdin.end();}};
}

// A separate helper only handles the owner of an active pairing popup.
// No desktop automation runtime or installed DLLs are required for it.
export function openBrowserWindow(){
  allowedWindows();
  return pipe(powershell,[...power,'-BrowserWindow'],{max:2048});
}

export function windowsDriver(root,packageManager,{openPipe=pipe}={}){
  let helper,jobHelper,driver,start,stopping,last,recovery;
  const startupTimeoutMs=24000; // Includes cold PowerShell launch and native bridge compilation.
  const windows=()=>{
    allowedWindows();
    return helper??=openPipe(powershell,power);
  };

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
    if(driver&&!start)return driver;
    if(start)return start;
    const checkpoint=()=>{guard();if(stopping||recovery)throw driverError('driver_stopping');};
    start=(async()=>{
      const directory=await packageManager.verified();
      checkpoint();
      if(openPipe===pipe)allowedWindows();
      const cwd=resolve(root,'maa-runtime');
      await mkdir(cwd,{recursive:true});await directPath(cwd,true);
      checkpoint();
      const instance=driver=openPipe(powershell,[...power,'-Worker'],{cwd,max:15*1024*1024});
      try{
        await job('attach',{pid:instance.child.pid},startupTimeoutMs);
        checkpoint();
        const version=await instance.request({command:'load',directory:resolve(directory)},startupTimeoutMs);
        if(!/^v?6\./.test(version))throw driverError('maa_version');
        checkpoint();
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
    const instance=driver;
    recovery??=last;
    driver=null;
    instance?.close();
    stopping=(async()=>{
      try{
        await start?.catch(()=>{});
        if(instance&&!await Promise.race([instance.exit.then(()=>true),delay(1800).then(()=>false)])){
          driver=instance;
          await job('kill',{},500).catch(closeJob);
          if(!await Promise.race([instance.exit.then(()=>true),delay(700).then(()=>false)])){
            throw driverError('process_still_running');
          }
          driver=null;
        }
        if(recovery){
          if(!await job('restore',recovery,5000))throw driverError('restore_unconfirmed');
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
  async function dispatch(instance,action,options,identity,guard,signal){
    guard();
    if(!identity||instance!==driver||last||stopping||recovery)throw driverError('driver_stopping');
    const reservation={identity,lease:randomBytes(16).toString('hex')};
    last=reservation;
    const cancel=()=>{void stop().catch(()=>{});};
    signal?.addEventListener('abort',cancel,{once:true});
    let refused;
    try{
      await job('arm',reservation);
      guard();
      if(instance!==driver||stopping||signal?.aborted)throw driverError('driver_stopping');
      let result;
      try{result=await instance.request({command:'execute',action,options,...reservation},8500);}
      catch(error){
        // Synchronous precondition failures occur before sending input. The
        // worker has already restored the window. Also require independent
        // confirmation by the supervisor before reusing the warm worker.
        if(error?.code==='choice_changed'&&action==='click'&&Number.isInteger(options.optionIndex)){
          // Only the selector lookup in Choose can signal this before any notification.
          refused=driverError('invalid_control');
        }else{
          if(!['office_view_changed','nonempty_document','invalid_reference','text_changed','control_changed','canvas_changed'].includes(error?.code))throw error;
          refused=error;
        }
      }
      if(instance!==driver||stopping)throw driverError('driver_stopping');
      if(!await job('restore',reservation))throw driverError('restore_unconfirmed');
      guard();
      if(!refused)return result;
    }catch(error){
      await stop();
      throw error;
    }finally{
      signal?.removeEventListener('abort',cancel);
      if(last===reservation)last=null;
    }
    throw refused;
  }
  async function native(command,args={}){
    if(stopping||recovery)throw driverError('driver_stopping');
    if(!['list','read'].includes(command))throw driverError('invalid_command');
    // The first request includes PowerShell startup and compilation of the native bridge.
    const timeout=!helper?startupTimeoutMs:command==='list'?18000:7500;
    try{return await windows().request({command,...args},timeout);}
    catch(error){await closeReader();throw error;}
  }
  return {native,stop,dispose:stop,async warmup(guard){await get(guard);},
    async call(name,args,identity,guard,verify,signal){
      const instance=await get(guard);
      const current=await verify();
      return dispatch(instance,name,args,current??identity,guard,signal);
    }};
}
