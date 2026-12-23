import { stat, realpath, readdir, lstat, open } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, extname, join, win32, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { mentionedPaths, toolStrings } from './file-mentions.mjs';

const actions=new Set(['open','run','reveal','open-with']);
const executables=new Set(['.exe','.bat','.cmd']);
// Only explicit Run actions start executables. Other code opens through the application picker.
const documents=new Set('.md .mdx .txt .log .pdf .doc .docx .odt .rtf .xls .xlsx .ods .csv .ppt .pptx .odp .png .jpg .jpeg .gif .webp .bmp .svg .ico .mp3 .wav .mp4 .mov .mkv .html .htm .zip'.split(' '));
const imageExtensions=new Set('.png .jpg .jpeg .gif .webp .bmp .ico .avif .svg'.split(' '));
const pngSignature=Buffer.from('89504e470d0a1a0a','hex');
function rasterMime(bytes){
  const text=bytes.toString('latin1',0,12);
  if(bytes.subarray(0,pngSignature.length).equals(pngSignature))return 'image/png';
  if(text.startsWith('\xff\xd8\xff'))return 'image/jpeg';
  if(/^GIF8[79]a/.test(text))return 'image/gif';
  if(/^RIFF[\s\S]{4}WEBP/.test(text))return 'image/webp';
  if(text.startsWith('BM'))return 'image/bmp';
  if(text.startsWith('\0\0\x01\0'))return 'image/x-icon';
  if(text.slice(4)==='ftypavif'||text.slice(4)==='ftypavis')return 'image/avif';
  return null;
}
function svgDoctypeEnd(text){
  const start=/^<!DOCTYPE\s+svg(?=[\s[>])/.exec(text);
  if(!start)return -1;
  let subset=false;
  for(let i=start[0].length;i<text.length;i++){
    const ch=text[i];
    if(ch==='"'||ch==="'"){
      i=text.indexOf(ch,i+1);
      if(i===-1)return -1;
    }else if(subset&&text.startsWith('<!--',i)){
      i=text.indexOf('-->',i+4);
      if(i===-1)return -1;
      i+=2;
    }else if(ch==='[')subset=true;
    else if(ch===']')subset=false;
    else if(ch==='>'&&!subset)return i+1;
    else if(ch==='<'&&!subset)return -1;
  }
  return -1;
}
function isSvg(bytes){
  if(bytes.includes(0))return false;
  let text;
  try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{return false;}
  text=text.trimStart().replace(/^<\?xml\s[^]*?\?>/,'').trimStart();
  let doctype=false;
  while(text.startsWith('<!--')||(!doctype&&text.startsWith('<!DOCTYPE'))){
    if(text.startsWith('<!--')){
      const end=text.indexOf('-->',4);
      if(end===-1)return false;
      text=text.slice(end+3).trimStart();
    }else{
      // Consume a quoted external identifier or a complete internal subset without expanding entities.
      const end=svgDoctypeEnd(text);
      if(end===-1)return false;
      text=text.slice(end).trimStart();
      doctype=true;
    }
  }
  return /^<svg(?:\s+[^\s"'<>/=]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*\s*\/?>/.test(text);
}
function referenceValue(reference,platform){
  if(typeof reference!=='string'||!reference.trim()||reference.length>8192||/[\x00-\x1f\x7f]/.test(reference))throw new Error('文件路径无效');
  let value=reference.trim();
  if(/^file:/i.test(value)){
    let url;try{url=new URL(value);}catch{throw new Error('文件路径无效');}
    if(url.hostname)throw new Error('暂不支持网络文件路径');
    url.hash='';url.search='';
    url.pathname=url.pathname.replace(/:\d+(?::\d+)?$/,'');
    try{value=fileURLToPath(url,{windows:platform==='win32'});}catch{throw new Error('文件路径无效');}
  }else{
    // Markdown URLs encode spaces; line/column anchors do not belong to the disk path.
    value=value.replace(/#L?\d+(?:[-:]L?\d+)*$/i,'').replace(/:\d+(?::\d+)?$/,'');
    try{value=decodeURIComponent(value);}catch{}
  }
  if(/[\x00-\x1f\x7f]/.test(value)||/^[/\\]{2}/.test(value))throw new Error('暂不支持网络文件路径');
  if(platform==='win32'){
    value=value.replace(/:\d+(?::\d+)?$/,'');
    if(/^\/[a-z]:[/\\]/i.test(value))value=value.slice(1);
    if(/[<>"|?*]/.test(value)||value.slice(/^[a-z]:/i.test(value)?2:0).includes(':')||/^[a-z]:(?![/\\])/i.test(value))throw new Error('文件路径无效');
  }else if(/^[a-z][\w+.-]*:/i.test(value))throw new Error('文件路径无效');
  return value;
}
export function localFilePath(reference,workspace,platform=process.platform){
  const paths=platform==='win32'?win32:posix,value=referenceValue(reference,platform);
  const path=paths.resolve(workspace,value);
  if(platform==='win32'&&!/^[a-z]:\\/i.test(path))throw new Error('暂不支持网络文件路径');
  return path;
}
export class FileActions{
  constructor({launch=launchWindowsFileAction,platform=process.platform,searchLimits={}}={}){
    this.launch=launch;this.platform=platform;
    this.searchLimits={maxEntries:50000,maxCandidates:50,timeoutMs:5000,...searchLimits};
  }
  // Folders behind the paths a reply or tool call wrote down, in the order they were written.
  async mentionedFolders(texts,workspace,limit){
    const paths=this.platform==='win32'?win32:posix,folders=new Map(),seen=new Set(),deadline=Date.now()+3000;
    let count=0;
    for(const text of texts)for(const readings of mentionedPaths(text,{platform:this.platform,limit})){
      if(++count>=limit||Date.now()>deadline)return {folders:[...folders.values()],incomplete:true};
      for(const reading of readings){
        let path,info;
        try{
          path=localFilePath(reading,workspace,this.platform);
          if(seen.has(path))break;
          info=await stat(path);
        }catch{continue;}
        seen.add(path);
        const named=info.isDirectory(),folder=named?path:paths.dirname(path);
        const key=this.platform==='win32'?folder.toLowerCase():folder,known=folders.get(key);
        const absolute=paths.isAbsolute(reading.replace(/^file:\/+/i,'/'));
        if(known){known.named||=named;known.absolute||=absolute;}
        else folders.set(key,{path:folder,named,absolute});
        break;
      }
    }
    return {folders:[...folders.values()],incomplete:false};
  }
  async findInFolders(wanted,folders){
    const paths=this.platform==='win32'?win32:posix,fold=text=>this.platform==='win32'?text.toLowerCase():text;
    const first=fold(wanted.split(paths.sep)[0]),tried=new Set(),found=new Map();
    for(const folder of folders){
      const bases=[folder.path];
      // "app\Start.cmd" next to a mention of "D:\out\app\docs" belongs to D:\out.
      for(let path=folder.path;paths.dirname(path)!==path;path=paths.dirname(path))if(fold(paths.basename(path))===first)bases.push(paths.dirname(path));
      for(const base of bases){
        const path=paths.join(base,wanted);
        if(tried.has(fold(path)))continue;
        tried.add(fold(path));
        try{
          const canonical=await realpath(path),info=await stat(canonical);
          if(!info.isFile()&&!info.isDirectory())continue;
          localFilePath(canonical,base,this.platform);
          found.set(fold(canonical),{path:canonical,name:paths.basename(canonical)||canonical,...info.isDirectory()?{directory:true}:{}});
        }catch{continue;}
        if(found.size>=this.searchLimits.maxCandidates)return [...found.values()];
      }
    }
    return [...found.values()];
  }
  async findInWorkspace(reference,workspace,missingPath){
    const paths=this.platform==='win32'?win32:posix,value=referenceValue(reference,this.platform);
    const inside=(root,path)=>{const relative=paths.relative(root,path);return relative!=='..'&&!relative.startsWith('..'+paths.sep)&&!paths.isAbsolute(relative);};
    // Explicit absolute paths and parent-directory references retain their meaning.
    if(paths.isAbsolute(value)||!inside(paths.resolve(workspace),missingPath))return null;
    const wanted=paths.relative(paths.resolve(workspace),missingPath),fold=text=>this.platform==='win32'?text.toLowerCase():text;
    let root;try{root=await realpath(workspace);}catch(error){if(['ENOENT','ENOTDIR'].includes(error.code))return null;throw error;}
    if(!(await stat(root)).isDirectory())return null;
    const directories=[root],visited=new Set(),candidates=[];
    const {maxEntries,maxCandidates,timeoutMs}=this.searchLimits,deadline=Date.now()+timeoutMs;
    let scanned=0,incomplete=false;
    scan:for(let index=0;index<directories.length;index++){
      if(scanned>=maxEntries||Date.now()>deadline){incomplete=true;break;}
      const directory=directories[index];let entries;
      try{
        // Recheck queued directories so junctions cannot extend the search scope.
        if((await lstat(directory)).isSymbolicLink())continue;
        const canonical=await realpath(directory);
        if(!inside(root,canonical)||visited.has(fold(canonical)))continue;
        visited.add(fold(canonical));entries=await readdir(canonical,{withFileTypes:true});
      }catch(error){if(['ENOENT','ENOTDIR','EACCES','EPERM'].includes(error.code)){incomplete=true;continue;}throw error;}
      entries.sort((a,b)=>a.name.localeCompare(b.name));
      for(const entry of entries){
        if(++scanned>maxEntries||Date.now()>deadline){incomplete=true;break scan;}
        if(entry.isSymbolicLink())continue;
        const path=paths.join(directory,entry.name);
        if(entry.isDirectory()){directories.push(path);continue;}
        if(!entry.isFile())continue;
        const relative=paths.relative(root,path),suffix=fold(relative),target=fold(wanted);
        if(suffix!==target&&!suffix.endsWith(paths.sep+target))continue;
        try{
          const canonical=await realpath(path);
          if(!inside(root,canonical)||(await lstat(path)).isSymbolicLink()||!(await stat(canonical)).isFile())continue;
          localFilePath(canonical,workspace,this.platform);
          candidates.push({path:canonical,name:paths.basename(canonical),relativePath:paths.relative(root,canonical)});
          if(candidates.length>=maxCandidates){incomplete=true;break scan;}
        }catch(error){if(['ENOENT','ENOTDIR','EACCES','EPERM'].includes(error.code)){incomplete=true;continue;}throw error;}
      }
    }
    candidates.sort((a,b)=>a.relativePath.localeCompare(b.relativePath));
    return {candidates,incomplete};
  }
  // origin is the reply that holds the link: {content,workspace,tools()}. Its own words come
  // first, then what the companion touched, and only then a search by name.
  async locate(reference,workspace,missingPath,origin){
    const paths=this.platform==='win32'?win32:posix,value=referenceValue(reference,this.platform);
    const wanted=paths.relative(paths.resolve(workspace),missingPath);
    const relative=!!wanted&&!paths.isAbsolute(value)&&wanted!=='..'&&!wanted.startsWith('..'+paths.sep)&&!paths.isAbsolute(wanted);
    // Explicit absolute paths and parent-directory references retain their meaning.
    if(!relative)throw Object.assign(new Error('文件不存在，可能已移动或删除；相对路径按当前对话的工作目录查找。'),{status:404});
    const base=origin?.workspace||workspace,choose=(source,candidates,searchIncomplete)=>({ambiguous:true,source,reference,candidates,searchIncomplete});
    const reply=await this.mentionedFolders(origin?.content?[origin.content]:[],base,300);
    // A companion's desk may work in its own copy of the project.
    const written=await this.findInFolders(wanted,base===workspace?reply.folders:[{path:base},...reply.folders]);
    if(written.length===1&&!reply.incomplete)return {...written[0],foundInReply:true};
    if(written.length)return choose('reply',written,reply.incomplete);
    const activity=await this.mentionedFolders(toolStrings(origin?.tools?.()),base,2000);
    const touched=await this.findInFolders(wanted,activity.folders);
    if(touched.length)return choose('activity',touched,activity.incomplete);
    const found=await this.findInWorkspace(reference,workspace,missingPath);
    if(found?.candidates.length)return choose('search',found.candidates,found.incomplete);
    const rank=folder=>(folder.absolute?0:2)+(folder.named?0:1);
    const mentioned=[...reply.folders].sort((a,b)=>rank(a)-rank(b))[0]?.path;
    const folder=mentioned||(found?paths.resolve(workspace):null);
    throw Object.assign(new Error('没找到这个文件'),{status:404,
      data:{...folder?{folder,folderSource:mentioned?'reply':'workspace'}:{},searchIncomplete:!!found?.incomplete}});
  }
  async resolve(reference,workspace,origin){
    const path=localFilePath(reference,workspace,this.platform);
    try{
      const canonical=await realpath(path),info=await stat(canonical);
      const directory=info.isDirectory();
      if(!info.isFile()&&!directory)throw new Error('请选择一个文件');
      // Also validate the destination of any filesystem link before giving it to the Shell.
      localFilePath(canonical,workspace,this.platform);
      const paths=this.platform==='win32'?win32:posix;
      return {path:canonical,name:paths.basename(canonical)||canonical,...(directory?{directory:true}:{})};
    }catch(error){
      if(['ENOENT','ENOTDIR'].includes(error.code)){
        return this.locate(reference,workspace,path,origin);
      }
      throw error;
    }
  }
  async readImage(reference,workspace,{maxBytes=20*1024*1024,origin}={}){
    const file=await this.resolve(reference,workspace,origin);
    if(file.ambiguous)return file;
    const fail=(status,message)=>Object.assign(new Error(message),{status});
    if(file.directory)throw fail(400,'请选择一个图片文件');
    const extension=extname(file.path).toLowerCase();
    if(!imageExtensions.has(extension))throw fail(415,'仅支持预览图片文件');
    const tooLarge=()=>fail(413,'图片超过 20 MB，暂不支持在手机端预览');
    let handle,bytes;
    try{
      handle=await open(file.path,'r');
      const info=await handle.stat();
      if(!info.isFile())throw fail(400,'请选择一个图片文件');
      if(info.size>maxBytes)throw tooLarge();
      const chunks=[];
      for await(const chunk of handle.createReadStream({end:maxBytes,autoClose:false}))chunks.push(chunk);
      bytes=Buffer.concat(chunks);
      if(bytes.length>maxBytes)throw tooLarge();
    }catch(error){
      if(['ENOENT','ENOTDIR'].includes(error.code))throw fail(404,'文件不存在');
      throw error;
    }finally{await handle?.close();}
    const mime=extension==='.svg'?(isSvg(bytes)?'image/svg+xml':null):rasterMime(bytes);
    if(!mime)throw fail(415,'文件内容不是受支持的图片');
    const etag='"'+createHash('sha256').update(bytes).digest('base64url')+'"';
    return {...file,bytes,mime,etag};
  }
  async perform(action,reference,workspace,origin){
    const texDefault=action==='open-tex-default';
    if(!actions.has(action)&&!texDefault)throw new Error('文件操作无效');
    const extension=action==='run'?extname(localFilePath(reference,workspace,this.platform)).toLowerCase():null;
    if(action==='run'&&!executables.has(extension))throw new Error('请选择 .exe、.bat 或 .cmd 文件运行');
    const file=await this.resolve(reference,workspace,origin);
    if(file.ambiguous)return file;
    if(file.directory&&action!=='open'&&action!=='reveal')throw new Error('请选择一个文件');
    const resolvedExtension=extname(file.path).toLowerCase();
    if(action==='run'&&extension!==resolvedExtension)throw new Error('链接和目标文件的扩展名不同，请使用实际文件路径');
    if(texDefault&&resolvedExtension!=='.tex')throw new Error('请选择 .tex 文件');
    const nativeAction=texDefault?'open':file.directory?'open-folder':action==='open'&&!documents.has(resolvedExtension)?'open-with':action;
    const result=await this.launch(nativeAction,file.path);
    return {...file,action:nativeAction,...result};
  }
  // The caller validates the folder; Explorer opens it like a double-click would.
  async openFolder(path){return {path,...await this.launch('open-folder',path)};}
}
export function launchWindowsFileAction(action,path){
  if(process.platform!=='win32')throw Object.assign(new Error('本机文件打开功能目前仅支持 Windows'),{status:501});
  if(!actions.has(action)&&action!=='open-folder')throw new Error('文件操作无效');
  const powershell=join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const helper=fileURLToPath(new URL('../scripts/windows-file-action.ps1',import.meta.url));
  return new Promise((ok,fail)=>{
    // File names travel as data through stdin. Never interpolate them into shell code.
    const child=spawn(powershell,['-NoLogo','-NoProfile','-NonInteractive','-STA','-ExecutionPolicy','Bypass','-File',helper],{cwd:dirname(helper),windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});
    let output='',errors='';
    child.stdout.on('data',chunk=>output=(output+chunk.toString('utf8')).slice(-16000));
    child.stderr.on('data',chunk=>errors=(errors+chunk.toString('utf8')).slice(-4000));
    child.once('error',fail);child.stdin.on('error',()=>{});
    child.once('close',code=>{
      if(code!==0){fail(new Error('Windows 文件操作失败：'+(errors.trim()||String(code))));return;}
      try{ok(JSON.parse(output.trim()));}catch{fail(new Error('Windows 未返回文件操作结果'));}
    });
    child.stdin.end(Buffer.from(JSON.stringify({action,path}),'utf8').toString('base64'));
  });
}
