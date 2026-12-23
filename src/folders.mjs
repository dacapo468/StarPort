import { copyFile, mkdir, open, readdir, rename, rm, stat, unlink } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export async function directoryPath(value) {
  if(typeof value!=='string'||!value.trim()||value.length>2000||value.includes('\0')||!isAbsolute(value))throw new Error('请输入文件夹的完整路径');
  const path=resolve(value);
  try{if(!(await stat(path)).isDirectory())throw new Error('not-directory');}
  catch(error){throw new Error(['EACCES','EPERM'].includes(error.code)?'没有权限打开这个文件夹':'文件夹不存在或无法访问');}
  return path;
}

// Desktop, Documents and Downloads can be redirected (for example into OneDrive), so ask Windows instead of guessing.
// The script is constant and prints base64 UTF-8 JSON, keeping non-ASCII folder names intact across code pages.
const shellFolderScript="$k='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders';$p=Get-ItemProperty -LiteralPath $k -ErrorAction SilentlyContinue;"+
  "$v=@{Desktop=[Environment]::GetFolderPath('Desktop');Documents=[Environment]::GetFolderPath('MyDocuments');Downloads=[Environment]::ExpandEnvironmentVariables([string]$p.'{374DE290-123F-4565-9164-39C4925E467B}')};"+
  "[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($v|ConvertTo-Json -Compress)))";
function windowsShellFolders(){
  const powershell=join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  return new Promise(done=>execFile(powershell,['-NoLogo','-NoProfile','-NonInteractive','-Command',shellFolderScript],{windowsHide:true,timeout:5000},(error,stdout)=>{
    try{done(error?{}:JSON.parse(Buffer.from(String(stdout).trim(),'base64').toString('utf8')));}catch{done({});}
  }));
}
let shellFolders;
export function userFolders(){
  shellFolders??=(process.platform==='win32'?windowsShellFolders():Promise.resolve({})).then(found=>
    [['桌面','Desktop'],['文档','Documents'],['下载','Downloads']].map(([label,key])=>({label,path:typeof found[key]==='string'&&isAbsolute(found[key])?found[key]:join(homedir(),key)})));
  return shellFolders;
}
async function existing(places){
  return (await Promise.all(places.map(async place=>{try{return(await stat(place.path)).isDirectory()?place:null;}catch{return null;}}))).filter(Boolean);
}

// Chinese by pinyin whatever the system language, after everything else. The zh collation alone
// would put Chinese before Latin, so each run of Chinese characters is compared separately.
const pinyin=new Intl.Collator('zh-CN-u-co-pinyin'),plain=new Intl.Collator('en',{sensitivity:'base',numeric:true}),exact=new Intl.Collator('en',{numeric:true});
const han=/^\p{Script=Han}/u;
const nameRuns=name=>name.normalize('NFC').match(/\p{Script=Han}+|\d+|[^]/gu)||[];
function compareRuns(a,b){
  for(let i=0;i<Math.min(a.length,b.length);i++){
    const chinese=han.test(a[i]);
    const order=chinese!==han.test(b[i])?(chinese?1:-1):(chinese?pinyin:plain).compare(a[i],b[i]);
    if(order)return order;
  }
  return a.length-b.length;
}
export function sortByName(items){
  return items.map(item=>({item,runs:nameRuns(item.name)}))
    .sort((a,b)=>compareRuns(a.runs,b.runs)||exact.compare(a.item.name,b.item.name)).map(({item})=>item);
}

export async function browseFolders(value,defaultPath,places=userFolders) {
  const path=await directoryPath(value||defaultPath);let entries;
  try{entries=await readdir(path,{withFileTypes:true});}
  catch{throw new Error('没有权限打开这个文件夹');}
  const listed=await Promise.all(entries.map(async entry=>{
    const child=join(path,entry.name);
    let directory=entry.isDirectory(),file=entry.isFile();
    if(entry.isSymbolicLink())try{const info=await stat(child);directory=info.isDirectory();file=info.isFile();}catch{}
    return directory?{name:entry.name,path:child}:file?{name:entry.name,file:true}:null;
  }));
  const folders=sortByName(listed.filter(item=>item&&!item.file));
  // Files are listed by name only, so the picker shows where something dropped in has landed.
  const allFiles=sortByName(listed.filter(item=>item?.file));
  const files=allFiles.slice(0,FILE_LIST_LIMIT).map(({name})=>({name}));
  const roots=[...(await existing(await places())).map(place=>({...place,kind:'place'})),{label:'主目录',path:homedir(),kind:'place'},{label:'默认工作目录',path:defaultPath,kind:'place'}];
  if(process.platform==='win32'){
    const drives=await Promise.all('ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(async drive=>{
      const path=drive+':\\';try{return(await stat(path)).isDirectory()?{label:drive+':',path,kind:'drive'}:null;}catch{return null;}
    }));roots.push(...drives.filter(Boolean));
  }else roots.push({label:'/',path:'/',kind:'drive'});
  return {path,parent:dirname(path)===path?null:dirname(path),folders,files,fileCount:allFiles.length,roots};
}
const FILE_LIST_LIMIT=400;

// Windows rejects these names in every folder; trailing dots would be silently dropped.
const reservedName=/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i;
export function folderName(name) {
  const clean=typeof name==='string'?name.trim():'';
  if(!clean||clean.length>255||/[<>:"/\\|?*\x00-\x1f]/.test(clean)||clean.endsWith('.')||reservedName.test(clean))throw new Error('文件夹名称无效，不能包含 \\ / : * ? " < > |，也不能以句点结尾');
  return clean;
}
export async function createFolder(parent,name) {
  const base=await directoryPath(parent),clean=folderName(name);
  const path=join(base,clean);
  try{await mkdir(path);}
  catch(error){
    if(error.code==='EEXIST')throw Object.assign(new Error('已存在同名的文件夹或文件'),{status:409});
    throw new Error(['EACCES','EPERM'].includes(error.code)?'没有权限在这里新建文件夹':'无法新建文件夹');
  }
  return {name:clean,path};
}

// ---- Things dropped into the folder picker -------------------------------------------------
// Nothing is ever overwritten: a taken name becomes "name (2).ext", "name (3).ext", …

// A dropped item's file name, made safe for Windows: no path parts, reserved characters or names.
export function droppedName(name,fallback='未命名'){
  let clean=String(name??'').replaceAll('\\','/').split('/').pop().replace(/[<>:"|?*\x00-\x1f]/g,'_').trim().replace(/[. ]+$/,'');
  if(!clean)clean=fallback;
  if(reservedName.test(clean))clean='_'+clean;
  if(clean.length>200){const ext=extname(clean).slice(0,16);clean=clean.slice(0,200-ext.length)+ext;}
  return clean;
}
const writeError=error=>Object.assign(new Error(['EACCES','EPERM'].includes(error.code)?'没有权限在这里保存文件':error.code==='ENOSPC'?'磁盘空间不足':'无法保存文件'),{status:400});
// Reserves a free name by creating it, so two drops at once cannot pick the same one.
async function claimName(dir,name){
  const ext=extname(name),stem=ext?name.slice(0,-ext.length):name;
  for(let n=1;n<=999;n++){
    const path=join(dir,n===1?name:`${stem} (${n})${ext}`);
    try{return {path,handle:await open(path,'wx')};}
    catch(error){if(error.code!=='EEXIST')throw writeError(error);}
  }
  throw new Error('同名文件太多，请先整理这个文件夹');
}

export const DROP_LIMIT=4*1024**3;
// Streams a dropped file's bytes (a copy) into the folder.
export async function receiveFile(folder,name,source,limit=DROP_LIMIT){
  const dir=await directoryPath(folder);
  const {path,handle}=await claimName(dir,droppedName(name));
  let size=0;
  const counter=new Transform({transform(chunk,_encoding,done){
    size+=chunk.length;
    done(size>limit?Object.assign(new Error(`文件超过 ${Math.round(limit/1024**3)} GB，请直接在资源管理器里移动`),{status:413}):null,chunk);
  }});
  try{await pipeline(source,counter,handle.createWriteStream());}
  catch(error){
    await handle.close().catch(()=>{});await rm(path,{force:true}).catch(()=>{});
    throw error.status?error:writeError(error);
  }
  return {name:basename(path),path,size};
}

// Folders a file dragged out of Windows is likely to come from: every open Explorer window,
// the desktops and Downloads. Paths come back as base64 UTF-8 JSON, like the shell folders above.
const explorerScript="$p=@();try{foreach($w in (New-Object -ComObject Shell.Application).Windows()){try{$f=$w.Document.Folder.Self.Path;if($f){$p+=[string]$f}}catch{}}}catch{};"+
  "[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject @($p) -Compress)))";
function explorerWindows(){
  if(process.platform!=='win32')return Promise.resolve([]);
  const powershell=join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  return new Promise(done=>execFile(powershell,['-NoLogo','-NoProfile','-NonInteractive','-Command',explorerScript],{windowsHide:true,timeout:6000},(error,stdout)=>{
    try{const list=error?[]:JSON.parse(Buffer.from(String(stdout).trim(),'base64').toString('utf8'));done(Array.isArray(list)?list:[]);}catch{done([]);}
  }));
}
export async function dropSources(){
  const [windows,places]=await Promise.all([explorerWindows(),userFolders()]);
  const pub=process.platform==='win32'?[join(process.env.PUBLIC||'C:\\Users\\Public','Desktop')]:[];
  const all=[...windows,...places.filter(place=>place.label!=='文档').map(place=>place.path),...pub].filter(path=>typeof path==='string'&&isAbsolute(path));
  return [...new Map(all.map(path=>[dropKey(path),resolve(path)])).values()];
}
const dropKey=path=>process.platform==='win32'?resolve(path).toLowerCase():resolve(path);

// The browser hands over a dropped file's bytes but not where it came from. A file is moved only
// when exactly one file with the same name, size and modification time sits in one of those
// folders; anything else is reported as unmatched, and the page then sends a copy.
export async function moveDropped(folder,files,{sources=dropSources}={}){
  const dir=await directoryPath(folder);
  if(!Array.isArray(files)||!files.length||files.length>200)throw new Error('文件列表无效');
  const places=await sources();
  const results=[];
  for(const item of files)results.push(await moveOne(dir,item,places).catch(error=>({status:'unmatched',error:error.message})));
  return {results};
}
async function moveOne(dir,item,places){
  const name=typeof item?.name==='string'?item.name:'',size=Number(item?.size),time=Number(item?.lastModified);
  if(!name||name!==basename(name)||name==='.'||name==='..'||!Number.isFinite(size)||!Number.isFinite(time))return {status:'unmatched'};
  const found=[];
  for(const place of places){
    const path=join(place,name);
    try{const info=await stat(path);if(info.isFile()&&info.size===size&&Math.abs(Math.floor(info.mtimeMs)-time)<=2)found.push(path);}catch{}
  }
  if(found.length!==1)return {status:'unmatched'};
  const source=found[0];
  if(dropKey(dirname(source))===dropKey(dir))return {status:'same',name:basename(source),path:source};
  const {path,handle}=await claimName(dir,droppedName(name));
  await handle.close();
  const done=status=>({status,name:basename(path),path,from:source});
  try{await rename(source,path);return done('moved');}
  catch(error){
    // Another drive, or the original is locked or protected: copy it, and remove the original only across drives.
    try{await copyFile(source,path);}
    catch{await rm(path,{force:true}).catch(()=>{});return {status:'unmatched'};}
    if(error.code!=='EXDEV')return done('copied');
    try{await unlink(source);return done('moved');}catch{return done('copied');}
  }
}

const imageTypes={'image/png':'.png','image/jpeg':'.jpg','image/gif':'.gif','image/webp':'.webp','image/svg+xml':'.svg','image/avif':'.avif','image/bmp':'.bmp','image/x-icon':'.ico','image/vnd.microsoft.icon':'.ico','image/tiff':'.tif'};
const imageExtensions=new Set([...Object.values(imageTypes),'.jpeg','.tiff']);
// Saves an image from a web page that the browser could not read itself.
export async function fetchImage(folder,url,{fetcher=fetch,limit=50*1024*1024}={}){
  const dir=await directoryPath(folder);
  let parsed;try{parsed=new URL(url);}catch{throw new Error('图片地址无效');}
  if(!['http:','https:'].includes(parsed.protocol)||parsed.username||parsed.password)throw new Error('图片地址无效');
  let response;
  try{response=await fetcher(parsed.href,{redirect:'follow',signal:AbortSignal.timeout(20000),headers:{accept:'image/*'}});}
  catch{throw new Error('无法下载这张图片');}
  if(!response.ok)throw new Error(`无法下载这张图片（${response.status}）`);
  const type=String(response.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
  if(!type.startsWith('image/')||!response.body)throw Object.assign(new Error('这个链接不是图片'),{status:415});
  if(Number(response.headers.get('content-length'))>limit)throw Object.assign(new Error('图片超过 50 MB'),{status:413});
  let name='';try{name=decodeURIComponent(parsed.pathname.split('/').pop()||'');}catch{}
  name=droppedName(name,'图片');
  if(imageTypes[type]&&!imageExtensions.has(extname(name).toLowerCase()))name+=imageTypes[type];
  return receiveFile(dir,name,Readable.fromWeb(response.body),limit);
}
