import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, readdir, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

const ID=/^[a-z0-9][a-z0-9-]{0,40}$(?![\s\S])/;
const FILE=/^([a-z0-9][a-z0-9-]{0,40})\.mjs$(?![\s\S])/;
const WINDOWS_DEVICE=/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/;
const MAX_SOURCE_BYTES=1024*1024;
const DISABLED=Object.freeze({enabled:false,confirmed:false});
const SETTING='plugins.userState';

export function pluginError(message,status=400,options){
  return Object.assign(Error(message,options),{status});
}

function validId(id){
  return typeof id==='string'&&ID.test(id)&&!WINDOWS_DEVICE.test(id);
}

export class UserPlugins{
  constructor(dataDir,store){
    this.base=dataDir;
    this.dir=dataDir?join(dataDir,'user-plugins'):null;
    this.store=store?.setting&&store?.setSetting?store:null;
    this.entries=new Map();
    this.states=new Map();
    this.loadedState=false;
  }
  state(id){return this.states.get(id)??DISABLED;}
  catalog(){
    return [...this.entries.values()].map(({id,module,fiber,error})=>{
      const {title,description}=module?.meta??{};
      const {enabled,confirmed}=this.state(id);
      return {id,title:typeof title==='string'?title:id,description:typeof description==='string'?description:'',
        source:'user',optional:true,defaultEnabled:false,enabled,active:!!fiber,error,needsConfirmation:!confirmed};
    });
  }
  async ensureDirectory(create=false){
    if(!this.dir){
      if(create)throw pluginError('用户插件代码目录未配置',503);
      return false;
    }
    if(create)await mkdir(this.dir,{recursive:true});
    try{
      const directory=await lstat(this.dir);
      const root=await realpath(this.base);
      const target=await realpath(this.dir);
      if(directory.isSymbolicLink()||!directory.isDirectory()||relative(root,target)!=='user-plugins'){
        throw pluginError('用户插件代码目录无效或为符号链接',409);
      }
      return true;
    }catch(error){
      if(error.code==='ENOENT'&&!create)return false;
      throw error;
    }
  }
  async inspect(id){
    if(!validId(id))throw pluginError('用户插件标识无效');
    if(!await this.ensureDirectory())throw pluginError('找不到用户插件代码',404);
    const path=join(this.dir,id+'.mjs');
    let info;
    try{info=await lstat(path,{bigint:true});}
    catch(error){
      if(error.code==='ENOENT')throw pluginError('找不到用户插件代码',404);
      throw error;
    }
    if(info.isSymbolicLink()||!info.isFile()||relative(await realpath(this.dir),await realpath(path))!==id+'.mjs'){
      throw pluginError('用户插件代码须为目录内的普通文件，禁止符号链接',409);
    }
    if(info.size>MAX_SOURCE_BYTES)throw pluginError('用户插件代码不能超过 1 MiB',413);
    return {path,stamp:[info.ino,info.size,info.mtimeNs,info.ctimeNs].join(':')};
  }
  async loadState(){
    if(this.loadedState)return;
    const path=join(this.base,'user-plugin-state.json');
    let saved;
    try{
      if(this.store)saved=this.store.setting(SETTING,{});
      else{
        const info=await lstat(path);
        if(info.isSymbolicLink()||!info.isFile())throw pluginError('用户插件状态文件须为普通文件',409);
        saved=JSON.parse(await readFile(path,'utf8'));
      }
    }catch(error){if(error.code!=='ENOENT')throw error;}
    for(const [id,state] of Object.entries(saved??{})){
      if(validId(id)&&state?.confirmed===true)this.states.set(id,{confirmed:true,enabled:state.enabled===true});
    }
    this.loadedState=true;
  }
  async writeState(states){
    if(this.store){
      this.store.setSetting(SETTING,Object.fromEntries(states));
      this.states=states;
      return;
    }
    const path=join(this.base,'user-plugin-state.json'),temp=join(this.base,'.user-plugin-state-'+randomUUID()+'.tmp');
    await writeFile(temp,JSON.stringify(Object.fromEntries(states))+'\n',{flag:'wx',mode:0o600});
    try{await rename(temp,path);}
    finally{await unlink(temp).catch(error=>{if(error.code!=='ENOENT')throw error;});}
    this.states=states;
  }
  async save(id,state){
    if(!await this.ensureDirectory())throw pluginError('找不到用户插件代码目录',404);
    const states=new Map(this.states);
    if(state?.confirmed)states.set(id,state);
    else states.delete(id);
    await this.writeState(states);
  }
  async scan(isOfficial,failed){
    const files=new Map();
    if(!this.dir)return files;
    await this.loadState();
    if(await this.ensureDirectory()){
      for(const {name} of await readdir(this.dir,{withFileTypes:true})){
        const id=FILE.exec(name)?.[1];
        if(!validId(id))continue;
        if(isOfficial(id)){
          failed.push({file:name,error:'用户插件标识与官方插件冲突'});
          continue;
        }
        try{files.set(id,await this.inspect(id));}
        catch(error){if(error.status!==404)files.set(id,{error:error.message});}
      }
    }
    const retained=new Map([...this.states].filter(([id])=>files.has(id)));
    if(retained.size!==this.states.size)await this.writeState(retained);
    return files;
  }
  async add({filename,source,confirmed},isOfficial){
    if(confirmed!==true)throw pluginError('导入用户插件前须确认其来源',403);
    const id=typeof filename==='string'?FILE.exec(filename)?.[1]:undefined;
    if(!validId(id))throw pluginError('文件名须为有效插件标识加 .mjs');
    if(isOfficial(id))throw pluginError('用户插件标识与官方插件冲突',409);
    if(this.entries.has(id))throw pluginError('用户插件标识已存在',409);
    if(typeof source!=='string'||!source.trim())throw pluginError('用户插件代码不能为空');
    if(Buffer.byteLength(source,'utf8')>MAX_SOURCE_BYTES)throw pluginError('用户插件代码不能超过 1 MiB',413);
    await this.ensureDirectory(true);
    await this.loadState();
    const path=join(this.dir,filename);
    let handle;
    try{
      handle=await open(path,'wx',0o600);
    }catch(error){
      if(error.code==='EEXIST')throw pluginError('用户插件文件已存在',409);
      throw error;
    }
    try{
      if(this.states.has(id))await this.save(id,null);
      try{await handle.writeFile(source,'utf8');}
      finally{await handle.close();}
    }catch(error){
      await handle.close().catch(()=>{});
      await unlink(path).catch(()=>{});
      throw error;
    }
    return id;
  }
  async remove(id){
    let file;
    try{file=await this.inspect(id);}
    catch(error){
      if(error.status!==404&&error.status!==413)throw error;
      if(error.status===413)file={path:join(this.dir,id+'.mjs')};
    }
    if(this.states.has(id)){
      const previous=this.state(id);
      await this.save(id,null);
      try{if(file)await unlink(file.path);}
      catch(error){await this.save(id,previous);throw error;}
    }else if(file)await unlink(file.path);
  }
  async load(id,file){
    const current=await this.inspect(id);
    if(current.stamp!==file.stamp)throw pluginError('用户插件文件在加载期间发生变化',409);
    const url=pathToFileURL(current.path);
    url.searchParams.set('v',randomUUID());
    const module=await import(url.href);
    if(Object.hasOwn(module,'name')&&module.name!==id)throw pluginError('用户插件 name 必须等于文件标识');
    if(typeof module.apply!=='function')throw pluginError('用户插件须导出 apply(ctx)');
    return module;
  }
}
