import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {lstat,realpath,mkdir,mkdtemp,open,rename,unlink,rmdir,copyFile,readdir} from 'node:fs/promises';
import {join,resolve,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {downloadDetails,proxyFetch} from '../net-proxy.mjs';

const script=fileURLToPath(new URL('./maa.ps1',import.meta.url));
export const powershell=join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
export const power=['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script];
const run=promisify(execFile);
export const DRIVER_VERSION='6.0.0';
const release='https://github.com/MaaXYZ/MaaFramework/releases/download/v6.0.0/MAA-win-x86_64-v6.0.0.zip';
const archiveBytes=85153809;
const archiveHash='269a1be199612eee7088777f92228d589f3ea1e5d5d941aaf346cd322e7e1191';
// Only the Win32 runtime and the DLLs on its import graph, never an installer or a plugin.
const files={
  'MaaFramework.dll':'465e3ce110b70afa0a571d2b170eddbea00c20df85bc584be4d774065c08026f',
  'DirectML.dll':'9c9e6d822561c6c41b90e6994b3e8857cf1d66dbfb1e0c4c799c7c89b4e92da1',
  'fastdeploy_ppocr_maa.dll':'671feaeeaa4d8f34719b8e75f279c810cc80c0db37f100778975f75d12c2f192',
  'MaaControlUnit.dll':'5932572978c005d9a74186d9182b864154706beb7b11db09719f7956d75101b6',
  'MaaUtils.dll':'564e5b240608d50c0dd8a02cca7e90dfd794dce2b8ee4366ef88943997a00e8d',
  'MaaWin32ControlUnit.dll':'b681323071f3c1b8999667e4912b376c94975c374db22969d417a4b6637a291d',
  'onnxruntime_maa.dll':'29c654b2b6ba9eed0fc5fc94dd43407b2128a01ca02a8d32ab7aa6efdffc03e1',
  'opencv_world4_maa.dll':'34524a1b28b343e16b8016f44c52046358576be0e84c393d17de1146502df555',
  'webgpu_dawn_maa.dll':'de591ae76b7db6da4f77f537d96a99f34c268c8ee33562523194d5d9e7080378',
};
const license=fileURLToPath(new URL('./licenses/LGPL-3.0-only.txt',import.meta.url));
const packageFiles=[...Object.keys(files),'LICENSE.txt'];
const lower=path=>resolve(path).toLowerCase();
const missing=error=>error?.code==='ENOENT';
export const driverError=code=>Object.assign(new Error(code),{code,status:409});
export function allowedWindows(){
  if(process.platform!=='win32'||process.arch!=='x64')throw driverError('windows_x64_required');
}

export async function directPath(path,directory){
  const info=await lstat(path);
  if(info.isSymbolicLink()||(directory?!info.isDirectory():!info.isFile()||info.nlink!==1)||
    lower(await realpath(path))!==lower(path))throw driverError('unsafe_path');
}
async function hash(path){
  const output=createHash('sha256');
  for await(const bytes of createReadStream(path))output.update(bytes);
  return output.digest('hex');
}

// A user-supplied, ABI-compatible build can be selected at app launch. Never write to it.
export function driverFiles(root,{custom=process.env.STARPORT_MAA_DIR,fetcher=proxyFetch}={}){
  const installed=join(root,'maa-'+DRIVER_VERSION);
  async function checkFiles(directory){
    await directPath(directory,true);
    for(const [name,digest] of Object.entries(files)){
      const path=join(directory,name);
      await directPath(path,false);
      if(await hash(path)!==digest)throw driverError('driver_integrity');
    }
    if((await readdir(directory)).some(name=>!packageFiles.includes(name)))throw driverError('driver_integrity');
  }
  async function verified(){
    if(custom){
      if(!isAbsolute(custom))throw driverError('unsafe_path');
      await directPath(custom,true);
      for(const name of ['MaaFramework.dll','MaaWin32ControlUnit.dll'])await directPath(join(custom,name),false);
      return resolve(custom);
    }
    await directPath(root,true);
    await checkFiles(installed);
    await directPath(join(installed,'LICENSE.txt'),false);
    return installed;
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
    verified,custom:!!custom,
    async clear(){
      if(custom)return;
      await directPath(root,true);
      for(const name of await readdir(root))if(/^maa-download-[a-zA-Z0-9]{6}$/.test(name))await clearTree(join(root,name));
      await clearTree(join(root,'maa-runtime'));
      await remove(installed,packageFiles);
    },
    async install(signal=new AbortController().signal,onProgress=()=>{}){
      allowedWindows();
      signal.throwIfAborted();
      if(custom){await verified();return;}
      try{await verified();return;}
      catch(error){if(!missing(error))throw error;}
      await directPath(root,true);
      const stage=await mkdtemp(join(root,'maa-download-'));
      const archive=join(stage,'release.zip'),candidate=join(stage,'stage');
      let proxy='direct',size=0;
      const report=phase=>onProgress({phase,received:size,total:archiveBytes,proxy});
      try{
        await directPath(stage,true);
        report('download');
        const timeout=AbortSignal.timeout(180000);
        const transfer=AbortSignal.any([signal,timeout]);
        let response,url=new URL(release);
        try{
          for(let hop=0;hop<4;hop++){
            response=await fetcher(url,{signal:transfer,redirect:'manual',credentials:'omit',refreshProxy:hop===0});
            proxy=downloadDetails({proxy:response.proxy}).proxy;
            report('download');
            if(response.status===200&&response.body)break;
            await response.body?.cancel();
            const location=response.headers.get('location');
            if(![301,302,303,307,308].includes(response.status)||!location||hop===3)throw {reason:'http'};
            const next=new URL(location,url);
            if(next.protocol!=='https:'||next.username||next.password||next.port||
              !(next.origin===url.origin||url.hostname==='github.com'&&
                ['release-assets.githubusercontent.com','objects.githubusercontent.com','github-releases.githubusercontent.com'].includes(next.hostname)))
              throw {reason:'http'};
            url=next;
          }
          if(Number(response.headers.get('content-length'))>archiveBytes){
            await response.body.cancel();
            throw driverError('download_too_large');
          }
          const file=await open(archive,'wx');
          const digest=createHash('sha256');
          try{
            for await(const bytes of response.body){
              transfer.throwIfAborted();
              if((size+=bytes.length)>archiveBytes)throw driverError('download_too_large');
              digest.update(bytes);
              await file.writeFile(bytes);
              report('download');
            }
          }finally{await file.close();}
          report('verify');
          if(digest.digest('hex')!==archiveHash)throw driverError('archive_integrity');
        }catch(error){
          signal.throwIfAborted();
          if(error?.code==='archive_integrity'||error?.code==='download_too_large')throw error;
          throw Object.assign(driverError('download_failed'),downloadDetails(error,timeout.aborted?'timeout':'network',proxy));
        }
        await mkdir(candidate);
        await run(powershell,[...power,'-Archive',archive,'-Destination',candidate,'-Entries',Object.keys(files).join(',')],
          {windowsHide:true,signal,timeout:40000});
        await checkFiles(candidate);
        await copyFile(license,join(candidate,'LICENSE.txt'),1);
        signal.throwIfAborted();
        await rename(candidate,installed);
      }finally{
        await remove(candidate,packageFiles);
        await remove(stage,['release.zip']);
      }
    },
  };
}
