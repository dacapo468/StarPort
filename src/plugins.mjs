import { Context } from 'cordis';
import { createHash, randomUUID } from 'node:crypto';
import { readdir, realpath, rm, stat } from 'node:fs/promises';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PromptParts } from './prompt-parts.mjs';
import { UserPlugins, pluginError } from './user-plugins.mjs';
import { createVoiceService } from './voice/service.mjs';

// Modules in src/plugins run on Cordis (https://github.com/cordiverse/cordis): each exports name, inject
// and apply(ctx), and whatever apply registers through ctx.effect is undone when the plugin unloads.
// So an edited plugin is swapped in place while conversations keep running; a copy that fails to import
// or start leaves the previous one in service. Only the plugin file itself is imported again: modules it
// imports keep their first copy, and Node holds every imported copy in memory until the server restarts.
export const PLUGIN_DIR=fileURLToPath(new URL('./plugins/',import.meta.url));
const CODE_ROOT=fileURLToPath(new URL('..',import.meta.url)),ACTIVE=2;
const UI_ID=/^[a-z0-9][a-z0-9-]{0,40}$/;
const SLOT=/^[a-z0-9_-]{1,64}$/;
const CHAT_TOOLBAR_ORDER='plugins.chatToolbarOrder';
const OFFICIAL_PACKAGES=new Set(['citation-check','computer-use','edge-bridge','focus-timer','latex','voice-input']);
const CORE_IDS=new Set(['world','prompt-snippets','music-library','music','music-toolbar']);
const RESERVED_IDS=new Set(['constructor','prototype']);
const PACKAGE_IMPORTS={
  'computer-use':{
    'src/plugins/computer-use.mjs':{
      '../computer-use/capabilities.mjs':'./computer-use/capabilities.mjs',
      '../net-proxy.mjs':'./net-proxy.mjs'
    },
    'src/computer-use/gateway.mjs':{'./capabilities.mjs':'./computer-use/capabilities.mjs',sharp:'sharp'},
    'src/computer-use/maa-runtime.mjs':{'../net-proxy.mjs':'./net-proxy.mjs'}
  },
  'voice-input':{
    'src/voice-input/assets.mjs':{'../net-proxy.mjs':'./net-proxy.mjs'},
    'src/voice-input/sources.mjs':{'../voice/archives.mjs':'./voice/archives.mjs'}
  },
  'citation-check':{
    'src/citation-check/service.mjs':{'../process.mjs':'./process.mjs'},
    'src/latex/build.mjs':{'../process.mjs':'./process.mjs'}
  },
  latex:{
    'src/latex/build.mjs':{'../process.mjs':'./process.mjs'},
    'src/latex/figures.mjs':{'../process.mjs':'./process.mjs'}
  }
};

function childPath(root,file){
  const child=relative(root,file);
  return child&&child!=='..'&&!child.startsWith('..'+sep)&&!isAbsolute(child)?child.split(sep).join('/'):null;
}

async function importPackage(record,root,entry){
  const url=pathToFileURL(entry);
  const revision=randomUUID();
  url.searchParams.set('workshop',revision);
  const imports=record.source==='official'?PACKAGE_IMPORTS[record.id]:null;
  // Package-local static imports get the same revision as the entry. Shared official imports
  // resolve from the app even when its data directory is on another drive.
  const hooks=registerHooks({resolve(specifier,context,next){
    if(!context.parentURL?.startsWith('file:'))return next(specifier,context);
    const parent=new URL(context.parentURL);
    if(parent.searchParams.get('workshop')!==revision)return next(specifier,context);
    const name=childPath(root,fileURLToPath(parent));
    if(!name||!Object.hasOwn(record.manifest.files,name))return next(specifier,context);
    const aliases=imports&&Object.hasOwn(imports,name)?imports[name]:null;
    if(aliases&&Object.hasOwn(aliases,specifier)){
      return next(aliases[specifier],{...context,parentURL:import.meta.url});
    }
    const result=next(specifier,context);
    if(!result.url.startsWith('file:'))return result;
    const target=new URL(result.url);
    const path=childPath(root,fileURLToPath(target));
    if(!path||!Object.hasOwn(record.manifest.files,path))return result;
    target.searchParams.set('workshop',revision);
    return {...result,url:target.href};
  },load(href,context,next){
    if(!href.startsWith('file:'))return next(href,context);
    const url=new URL(href);
    if(url.searchParams.get('workshop')!==revision)return next(href,context);
    const file=fileURLToPath(url),name=childPath(root,file);
    if(!name||!name.endsWith('.mjs'))return next(href,context);
    // Feed the loader exactly the verified bytes, including relative imports.
    const source=readFileSync(file);
    if(createHash('sha256').update(source).digest('hex')!==record.manifest.files[name]){
      throw pluginError('已安装工坊包的文件哈希不符',422);
    }
    return {format:'module',source,shortCircuit:true};
  }});
  try{return await import(url.href);}
  finally{hooks.deregister();}
}

function staticSegments(path){
  try{
    return path.split('/').map(part=>{
      const value=decodeURIComponent(part);
      if(!value||/[\\/:*?"<>|#\x00-\x1f]|[. ]$/.test(value))throw Error('非法插件路径');
      if(process.platform==='win32'&&/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(value))throw Error('非法插件路径');
      return value;
    });
  }catch{return null;}
}

// Whether code the host cannot swap (the rest of src, scripts, dependencies) changed after `since`.
export function coreChangedSince(since,{root=CODE_ROOT,skip=PLUGIN_DIR}={}){
  const newer=path=>{
    let info;try{info=statSync(path);}catch{return false;}
    if(!info.isDirectory())return info.mtimeMs>since;
    return resolve(path)!==resolve(skip)&&readdirSync(path).some(name=>newer(join(path,name)));
  };
  return ['src','scripts','package.json','package-lock.json'].some(name=>newer(join(root,name)));
}

export class PluginHost{
  #turnMcp;
  #beforeDisable=new Map();
  constructor({dir=PLUGIN_DIR,services={},turnMcp=null,dataDir=null,onUiChange=null}={}){
    this.dir=dir;this.ctx=new Context();this.routes=new Map();this.loaded=new Map();this.packages=new Map();this.copies=0;
    this.workshop=services.workshop;
    this.store=services.store;this.#turnMcp=turnMcp;this.enabledOverrides={};
    const toolbarOrder=this.store?.setting?.(CHAT_TOOLBAR_ORDER,[]);
    this.toolbarOrder=Array.isArray(toolbarOrder)?[...new Set(toolbarOrder.filter(id=>typeof id==='string'&&UI_ID.test(id)))]:[];
    this.dataDir=dataDir?resolve(dataDir):null;this.tempDataDir=null;
    this.users=new UserPlugins(this.dataDir,this.store);
    this.userDir=this.users.dir;
    // Include the host's start time so a surviving page does not reuse old module URLs on restart.
    this.uis=new Map();this.uiVersion=Date.now();this.onUiChange=onUiChange;
    // routes and prompts are the host's own: what a plugin serves, and what it adds to a turn (prompt-parts.mjs).
    this.voice=services.voice||createVoiceService({workshop:this.workshop});
    for(const[name,value]of Object.entries({prompts:new PromptParts(),broadcast:()=>{},voice:this.voice,...services}))this.ctx.provide(name,value);
    this.ctx.provide('routes',{add:(path,handler,{auth='hub',skipMutationCount=false,immediate=false}={})=>{
      if(!['hub','custom'].includes(auth))throw Error('插件路由鉴权方式无效');
      if(this.routes.has(path))throw Error(`路由 ${path} 已被占用`);
      const route={handler,auth,skipMutationCount,immediate:auth==='hub'&&immediate===true};
      this.routes.set(path,route);
      return()=>{if(this.routes.get(path)===route)this.routes.delete(path);};
    }});
    this.ctx.provide('pluginDataDir',name=>{
      if(typeof name!=='string'||!/^[a-z0-9][a-z0-9-]{0,60}$/.test(name))throw Error('插件数据目录名称无效');
      const base=this.dataDir||(this.tempDataDir??=mkdtempSync(join(tmpdir(),'starport-plugin-data-')));
      const path=join(base,'plugins',name);
      mkdirSync(path,{recursive:true});
      return path;
    });
    this.ctx.provide('ui',{register:manifest=>this.registerUi(manifest)});
    this.queue=Promise.resolve();this.reload();
  }
  registerUi(manifest){
    const {id,title,slots=[],staticDir}=manifest||{};
    if(typeof id!=='string'||!UI_ID.test(id))throw Error('插件界面标识无效');
    if(this.uis.has(id))throw Error(`插件界面 ${id} 已被占用`);
    if(title!==undefined&&(typeof title!=='string'||[...title].length>80))throw Error('插件界面标题无效');
    if(staticDir!==undefined&&(typeof staticDir!=='string'||!isAbsolute(staticDir)||staticDir.includes('\0')))throw Error('插件静态目录须为绝对路径');
    if(!Array.isArray(slots))throw Error('插件界面插槽须为数组');
    const prefix=`/plugins/${id}/`,names=new Set();
    const entries=Array.from(slots, item=>{
      const {slot,entry}=item||{};
      if(typeof slot!=='string'||!SLOT.test(slot)||names.has(slot))throw Error('插件界面插槽无效或重复');
      if(typeof entry!=='string'||!entry.startsWith(prefix)||!staticSegments(entry.slice(prefix.length)))throw Error('插件界面入口无效');
      names.add(slot);
      return {slot,entry};
    });
    const registered={id,title:title??id,version:++this.uiVersion,slots:entries,staticDir};
    this.uis.set(id,registered);
    return ()=>{
      if(this.uis.get(id)!==registered)return;
      this.uis.delete(id);this.uiVersion++;
    };
  }
  listUi(){
    const optional=new Set(this.listCatalog().plugins.map(plugin=>plugin.id));
    const plugins=[...this.uis.keys()].sort().map(id=>{
      const {title,version,slots}=this.uis.get(id);
      return {id,title,version,slots:slots.map(slot=>({...slot})),...(optional.has(id)?{optional:true}:{})};
    });
    return {version:this.uiVersion,plugins,toolbarOrder:[...this.toolbarOrder],
      ...(this.workshop?.managed?{latexPackage:this.uis.has('latex')?this.packages.get('latex')?.record.version??null:null}:{})};
  }
  toolbarPlugins(){
    // The static buttons bracket the existing slot in the default workbench layout.
    const dynamic=[...this.uis.values()].filter(({slots})=>slots.some(({slot})=>slot==='chat-toolbar')).map(({id})=>id).sort();
    return ['latex',...dynamic,'music'].filter(id=>this.uis.has(id));
  }
  saveToolbarOrder(order){
    this.store?.setSetting?.(CHAT_TOOLBAR_ORDER,order);
    this.toolbarOrder=order;
  }
  syncToolbarOrder(){
    const added=this.toolbarPlugins().filter(id=>!this.toolbarOrder.includes(id));
    if(added.length)this.saveToolbarOrder([...this.toolbarOrder,...added]);
  }
  moveToolbarPlugin({id,anchor,side}={}){
    if(this.closing)return Promise.reject(Object.assign(Error('星港正在关闭'),{status:503}));
    const run=this.queue.then(()=>{
      const active=this.toolbarPlugins();
      if(id===anchor||!active.includes(id)||!active.includes(anchor)||!['before','after'].includes(side)){
        throw Object.assign(Error('顶栏插件顺序无效'),{status:400});
      }
      const order=this.toolbarOrder.filter(plugin=>plugin!==id);
      order.splice(order.indexOf(anchor)+Number(side==='after'),0,id);
      this.saveToolbarOrder(order);
      this.uiVersion++;
      const manifest=this.listUi();
      this.onUiChange?.(manifest);
      return manifest;
    });
    this.queue=run.catch(()=>{});
    return run;
  }
  async manifest(){await this.queue;return this.listUi();}
  async resolveStatic(urlPath){
    await this.queue;
    const match=/^\/plugins\/([^/]+)(?:\/(.*))?$/.exec(urlPath);
    if(!match||!UI_ID.test(match[1]))return null;
    const [,id,path]=match;
    const registration=this.uis.get(id);
    const staticDir=registration?.staticDir;
    if(!staticDir)return null;
    if(path===undefined)return {redirect:`/plugins/${id}/`};
    const segments=staticSegments(path||'index.html');
    if(!segments)return null;
    try{
      const root=await realpath(staticDir),file=await realpath(join(root,...segments));
      if(!childPath(root,file)||!(await stat(file)).isFile())return null;
      if(this.uis.get(id)!==registration)return null;
      const entry=this.packages.get(id);
      if(entry){
        const name=childPath(entry.root,file);
        if(!entry.fiber||!name||!Object.hasOwn(entry.record.manifest.files,name))return null;
      }
      return {id,file,isHtml:extname(file).toLowerCase()==='.html'};
    }catch(error){
      if(['ENOENT','ENOTDIR','ELOOP','EACCES','EPERM'].includes(error.code))return null;
      throw error;
    }
  }
  // Loads new and edited files and unloads removed ones; running plugins whose file is unchanged stay as they are.
  // Calls run one at a time, and requests wait for the one in progress instead of meeting a plugin mid-swap.
  reload(){
    if(this.closing)return this.closing;
    const run=this.queue.then(async()=>{
      const version=this.uiVersion;
      try{
        const result=await this.sync();
        await this.syncUsers(result);
        this.syncToolbarOrder();
        return result;
      }
      finally{if(version!==this.uiVersion)this.onUiChange?.(this.listUi());}
    }).catch(error=>({reloaded:[],removed:[],failed:[{file:basename(this.dir),error:error.message}]}));
    this.queue=run;return run;
  }
  async sync(){
    const files=new Map(),reloaded=[],removed=[],failed=[];
    let entries=[];try{entries=await readdir(this.dir,{withFileTypes:true});}catch(error){if(error.code!=='ENOENT')throw error;}
    const managed=this.workshop?.managed;
    for(const entry of entries.sort((a,b)=>a.name<b.name?-1:1)){
      if(!entry.isFile()||!entry.name.endsWith('.mjs'))continue;
      if(managed&&!CORE_IDS.has(basename(entry.name,'.mjs')))continue;
      const file=join(this.dir,entry.name);
      files.set(file,(await stat(file)).mtimeMs);
    }
    this.officialIds=new Set([...files.keys()].map(file=>basename(file,'.mjs')));
    for(const[file,loaded]of this.loaded)if(!files.has(file)){await loaded.fiber?.dispose();this.loaded.delete(file);removed.push(loaded.name);if(loaded.module.meta?.optional===true)this.uiVersion++;}
    for(const[file,mtime]of files){
      if(this.loaded.get(file)?.mtime===mtime)continue;
      try{reloaded.push(await this.swap(file,mtime));}catch(error){failed.push({file:basename(file),error:error.message});}
    }
    return {reloaded,removed,failed};
  }
  async swap(file,mtime){
    const module=await import(pathToFileURL(file).href+'?v='+ ++this.copies),old=this.loaded.get(file);
    const optional=module.meta?.optional===true;
    const name=module.name||basename(file,'.mjs');
    if(optional&&!UI_ID.test(name))throw Error('官方插件标识无效');
    if(this.packages.has(name)||[...this.loaded].some(([key,entry])=>key!==file&&entry.name===name))throw Error('插件标识重复');
    this.officialIds.add(name);
    const displaced=this.users.entries.get(name);
    if(displaced){
      await displaced.fiber?.dispose();
      displaced.fiber=null;
      displaced.stamp=null;
    }
    await old?.fiber?.dispose();
    const entry={name,module,fiber:null,mtime,error:null};
    try{
      if(!optional||this.enabled(entry))entry.fiber=await this.start(module);
      entry.name=entry.fiber?.name||name;
      this.loaded.set(file,entry);
      if(optional||old?.module.meta?.optional===true)this.uiVersion++;
      return entry.name;
    }catch(error){
      // Keep the previous copy and its mtime so reload can retry the edited file.
      if(old){
        try{old.fiber=old.fiber?await this.start(old.module):null;this.loaded.set(file,old);}
        catch{this.loaded.delete(file);}
      }else if(optional){
        this.loaded.set(file,{...entry,mtime:null,error:error.message});
        this.uiVersion++;
      }
      throw error;
    }
  }
  mutatePackages(action){
    if(this.closing)return Promise.reject(pluginError('星港正在关闭',503));
    const run=this.queue.then(async()=>{
      const version=this.uiVersion;
      try{return await action();}
      finally{if(version!==this.uiVersion)this.onUiChange?.(this.listUi());}
    });
    this.queue=run.catch(()=>{});
    return run;
  }
  async verifyPackage(entry){
    if(!this.workshop?.verifyPlugin)return;
    try{entry.record=await this.workshop.verifyPlugin(entry.record);}
    catch(error){
      if(this.packages.get(entry.name)===entry&&!entry.fiber)this.packages.delete(entry.name);
      throw error;
    }
  }
  async packageModule(entry){
    await this.verifyPackage(entry);
    const module=await importPackage(entry.record,entry.root,entry.file);
    if(module.name!==entry.name||typeof module.apply!=='function'){
      throw pluginError('工坊插件须导出与包标识一致的 name 和 apply(ctx)',422);
    }
    if(entry.record.source==='official'&&module.meta?.optional!==true){
      throw pluginError('工坊官方插件须声明为可选插件',422);
    }
    return module;
  }
  async startPackage(entry,verified=false){
    if(entry.retired)throw pluginError(entry.retired,409);
    if(entry.module&&!verified)await this.verifyPackage(entry);
    entry.module??=await this.packageModule(entry);
    return entry.record.source==='official'?this.start(entry.module):this.startUser(entry.name,entry.module);
  }
  async stopPackage(entry){
    if(!entry?.fiber)return;
    await this.#beforeDisable.get(entry.name)?.();
    await entry.fiber.dispose();
    entry.fiber=null;
  }
  async restorePackage(entry,error){
    try{entry.fiber=await this.startPackage(entry);}
    catch(restoreError){
      entry.error=restoreError.message;
      throw Error(error.message+'；恢复旧版本失败：'+restoreError.message,{cause:error});
    }
  }
  // The manager commits package files and its registry. The host only swaps the live Cordis fiber.
  applyPackage(record){
    return this.mutatePackages(async()=>{
      const {id,dir,manifest,source}=record;
      const official=source==='official';
      const old=this.packages.get(id);
      if(typeof id!=='string'||!UI_ID.test(id)||!['official','community'].includes(source)||
         manifest?.id!==id||manifest.type!=='plugin'||typeof manifest.entry!=='string'||!manifest.entry.endsWith('.mjs')||
         typeof dir!=='string'||!isAbsolute(dir)||!manifest.files||!Object.hasOwn(manifest.files,manifest.entry)){
        throw pluginError('工坊插件记录无效',422);
      }
      if(OFFICIAL_PACKAGES.has(id)!==official||CORE_IDS.has(id)||RESERVED_IDS.has(id)||this.officialIds?.has(id)||
         this.users.entries.has(id)||old&&old.record.source!==source){
        throw pluginError('工坊插件标识已被占用',409);
      }
      const root=await realpath(dir),file=await realpath(resolve(root,manifest.entry));
      if(childPath(root,file)!==manifest.entry||!(await stat(file)).isFile()){
        throw pluginError('工坊插件入口须为包内文件',422);
      }
      // An explicit Workshop install enables the plugin. Saved switches and legacy
      // migration defaults still take precedence. Window access is granted separately.
      const entry={name:id,record,root,file,module:null,fiber:null,error:null,defaultEnabled:true};
      // Keep migrated Cua packages in the registry for update/removal, but never import their code.
      if(official&&id==='computer-use'&&Object.hasOwn(manifest.files,'src/computer-use/driver.mjs')){
        await this.verifyPackage(entry);
        entry.retired=entry.error='旧版电脑操作已停用，请在工坊更新到 MaaFramework 版。';
      }
      const enabled=this.enabled(entry);
      if(!entry.retired&&(enabled||official))entry.module=await this.packageModule(entry);
      const defaultEnabled=record.migrating===true&&official&&entry.module?entry.module.meta.defaultEnabled!==false:entry.defaultEnabled;
      const settings=this.settings();
      const hasSaved=Object.hasOwn(settings,id)&&typeof settings[id]==='boolean';
      const wasActive=!!old?.fiber;
      await this.stopPackage(old);
      try{
        if(!entry.retired&&(hasSaved?settings[id]:defaultEnabled))entry.fiber=await this.startPackage(entry,true);
        this.syncToolbarOrder();
        if(!hasSaved&&defaultEnabled!==entry.defaultEnabled)this.saveEnabled({...settings,[id]:defaultEnabled});
        this.packages.set(id,entry);
        this.uiVersion++;
      }catch(error){
        await entry.fiber?.dispose();
        if(wasActive){
          try{await this.restorePackage(old,error);}
          finally{this.uiVersion++;}
        }
        throw error;
      }
    });
  }
  removePackage(id){
    return this.mutatePackages(async()=>{
      const entry=this.packages.get(id);
      if(!entry)return;
      await this.stopPackage(entry);
      this.packages.delete(id);
      this.uiVersion++;
    });
  }
  settings(){
    const settings=this.store?.setting?.('plugins.enabled',{})??this.enabledOverrides;
    return settings&&typeof settings==='object'&&!Array.isArray(settings)?settings:{};
  }
  enabled({name,module,retired,defaultEnabled=module?.meta?.defaultEnabled!==false}){
    if(retired)return false;
    const settings=this.settings();
    return Object.hasOwn(settings,name)&&typeof settings[name]==='boolean'?settings[name]:defaultEnabled;
  }
  saveEnabled(settings){
    if(this.store?.setSetting)this.store.setSetting('plugins.enabled',settings);
    else this.enabledOverrides=settings;
  }
  listCatalog(){
    const plugins=[...this.loaded.values()].filter(({module})=>module.meta?.optional===true).map(entry=>{
      const {name,module:{meta},fiber,error}=entry;
      return {id:name,title:meta.title??name,description:meta.description??'',optional:true,
        defaultEnabled:meta.defaultEnabled!==false,enabled:this.enabled(entry),active:!!fiber,error};
    }).concat([...this.packages.values()].map(entry=>{
      const {name,record,fiber,error,defaultEnabled}=entry;
      const {title,description}=entry.module?.meta??{};
      return {id:name,title:record.title??title??name,description:record.description??description??'',
        source:record.source,optional:true,defaultEnabled,enabled:this.enabled(entry),active:!!fiber,error};
    }),this.users.catalog()).sort((a,b)=>a.id.localeCompare(b.id));
    return {version:this.uiVersion,plugins};
  }
  setEnabled(id,enabled,{confirmed}={}){
    if(this.closing)return Promise.reject(Object.assign(Error('星港正在关闭'),{status:503}));
    const run=this.queue.then(async()=>{
      if(this.users.entries.has(id))return this.changeUserEnabled(id,enabled,confirmed);
      const entry=this.packages.get(id)??[...this.loaded.values()].find(entry=>entry.name===id&&entry.module.meta?.optional===true);
      if(!entry)throw Object.assign(Error('找不到可选插件'),{status:404});
      if(typeof enabled!=='boolean')throw Object.assign(Error('插件启用状态必须为布尔值'),{status:400});
      if(this.enabled(entry)!==enabled||!!entry.fiber!==enabled){
        const settings={...this.settings(),[id]:enabled};
        const wasActive=!!entry.fiber;
        let started;
        try{
          if(enabled&&!entry.fiber)started=await (entry.record?this.startPackage(entry):this.start(entry.module));
          if(!enabled){
            if(entry.record)await this.stopPackage(entry);
            else await this.#beforeDisable.get(id)?.();
          }
          if(started)this.syncToolbarOrder();
          this.saveEnabled(settings);
        }catch(error){
          await started?.dispose();
          try{
            entry.error=error.message;
            if(entry.record&&wasActive&&!entry.fiber)await this.restorePackage(entry,error);
          }finally{
            this.uiVersion++;
            this.onUiChange?.(this.listUi());
          }
          throw error;
        }
        if(!enabled){await entry.fiber?.dispose();entry.fiber=null;}
        else if(started)entry.fiber=started;
        entry.error=null;
        this.uiVersion++;
        this.onUiChange?.(this.listUi());
      }
      const catalog=this.listCatalog();
      return {plugin:catalog.plugins.find(plugin=>plugin.id===id),catalog,manifest:this.listUi()};
    });
    this.queue=run.catch(()=>{});
    return run;
  }
  isOfficialId(id){
    return CORE_IDS.has(id)||OFFICIAL_PACKAGES.has(id)||this.packages.has(id)
      ||this.officialIds?.has(id)||[...this.loaded.values()].some(entry=>entry.name===id);
  }
  async syncUsers(result){
    const files=await this.users.scan(id=>this.isOfficialId(id),result.failed);
    for(const [id,entry] of this.users.entries){
      if(files.has(id))continue;
      await entry.fiber?.dispose();
      this.users.entries.delete(id);
      result.removed.push(id);
      this.uiVersion++;
    }
    for(const [id,file] of files){
      let entry=this.users.entries.get(id);
      if(!entry){
        entry={id,module:null,fiber:null,stamp:null,error:null};
        this.users.entries.set(id,entry);
        this.uiVersion++;
      }
      if(file.error){
        if(entry.error!==file.error)this.uiVersion++;
        entry.error=file.error;
        entry.invalidFile=true;
        result.failed.push({file:id+'.mjs',error:file.error});
        continue;
      }
      if(entry.invalidFile){
        entry.invalidFile=false;
        entry.error=null;
        this.uiVersion++;
      }
      if(!this.users.state(id).enabled||entry.stamp===file.stamp)continue;
      try{
        await this.swapUser(entry,file);
        result.reloaded.push(id);
      }catch(error){
        result.failed.push({file:id+'.mjs',error:error.message});
      }
    }
  }
  async swapUser(entry,file){
    const {id,module:previous,fiber:previousFiber}=entry;
    try{
      const module=await this.users.load(id,file);
      await previousFiber?.dispose();
      entry.fiber=null;
      try{
        entry.fiber=await this.startUser(id,module);
      }catch(error){
        if(previousFiber){
          try{entry.fiber=await this.startUser(id,previous);}
          catch(restoreError){
            throw Error(error.message+'；恢复旧版本失败：'+restoreError.message,{cause:error});
          }
        }
        throw error;
      }
      entry.module=module;
      entry.stamp=file.stamp;
      entry.error=null;
    }catch(error){
      entry.error=error.message;
      throw error;
    }finally{this.uiVersion++;}
  }
  startUser(id,module){
    return this.start({name:id,inject:module.inject,apply:ctx=>{
      const cleanups=new Set();
      let disposed=false;
      ctx.effect(()=>()=>{
        disposed=true;
        for(const cleanup of cleanups)cleanup();
      });
      const register=add=>(...args)=>{
        if(disposed)throw Error('用户插件已卸载');
        const dispose=add(...args);
        const cleanup=()=>{if(cleanups.delete(cleanup))dispose();};
        cleanups.add(cleanup);
        return cleanup;
      };
      const prefix='/api/user-plugins/'+id+'/';
      const routes={add:register((path,handler,{auth='hub',skipMutationCount=false}={})=>{
        if(auth!=='hub'||typeof path!=='string'||!path.startsWith(prefix)||!staticSegments(path.slice(prefix.length))){
          throw Error('用户插件只能注册自身命名空间的 Hub 路由');
        }
        return this.ctx.routes.add(path,handler,{auth,skipMutationCount});
      })};
      const ui={register:register(manifest=>{
        if(manifest?.id!==id)throw Error('用户插件只能注册自身界面');
        return this.registerUi(manifest);
      })};
      return module.apply(new Proxy(ctx,{
        get(target,key,receiver){
          if(key==='routes')return routes;
          if(key==='ui')return ui;
          if(key==='pluginDataDir')return name=>{
            if(name!==id)throw Error('插件数据目录名称无效');
            return target.pluginDataDir(name);
          };
          return Reflect.get(target,key,receiver);
        }
      }));
    }},false);
  }
  async changeUserEnabled(id,enabled,confirmed){
    if(typeof enabled!=='boolean')throw pluginError('插件启用状态必须为布尔值');
    const entry=this.users.entries.get(id),state=this.users.state(id);
    if(enabled&&!state.confirmed&&confirmed!==true)throw pluginError('启用用户插件前须确认执行其代码',403);
    if(state.enabled!==enabled||!!entry.fiber!==enabled){
      try{
        if(enabled){
          try{await this.swapUser(entry,await this.users.inspect(id));}
          catch(error){entry.error=error.message;throw error;}
          try{
            this.syncToolbarOrder();
            await this.users.save(id,{enabled:true,confirmed:true});
          }catch(error){
            await entry.fiber?.dispose();
            entry.fiber=null;
            entry.stamp=null;
            throw error;
          }
        }else{
          await this.users.save(id,{...state,enabled:false});
          await entry.fiber?.dispose();
          entry.fiber=null;
          entry.stamp=null;
        }
        entry.error=null;
      }catch(error){
        entry.error=error.message;
        throw pluginError(error.message,error.status??422,{cause:error});
      }finally{
        this.uiVersion++;
        this.onUiChange?.(this.listUi());
      }
    }
    const catalog=this.listCatalog();
    return {plugin:catalog.plugins.find(plugin=>plugin.id===id),catalog,manifest:this.listUi()};
  }
  mutateUsers(action){
    if(this.closing)return Promise.reject(pluginError('星港正在关闭',503));
    const run=this.queue.then(async()=>{
      const version=this.uiVersion;
      try{
        await action();
        return {catalog:this.listCatalog(),manifest:this.listUi()};
      }finally{if(version!==this.uiVersion)this.onUiChange?.(this.listUi());}
    });
    this.queue=run.catch(()=>{});
    return run;
  }
  importUserPlugin({filename,source,confirmed}={}){
    return this.mutateUsers(async()=>{
      const id=await this.users.add({filename,source,confirmed},id=>this.isOfficialId(id));
      this.users.entries.set(id,{id,module:null,fiber:null,stamp:null,error:null});
      this.uiVersion++;
    });
  }
  removeUserPlugin(id){
    return this.mutateUsers(async()=>{
      const entry=this.users.entries.get(id);
      if(!entry)throw pluginError('找不到用户插件',404);
      await this.users.remove(id);
      await entry.fiber?.dispose();
      this.users.entries.delete(id);
      this.uiVersion++;
    });
  }
  async start(module,official=true){
    if(official&&this.#turnMcp&&Array.isArray(module.inject)&&module.inject.includes('turnMcp')){
      const original=module;
      const turnMcp=this.#turnMcp;
      const disable=()=>this.setEnabled(original.name,false);
      const beforeDisable=callback=>{
        this.#beforeDisable.set(original.name,callback);
        return ()=>{
          if(this.#beforeDisable.get(original.name)===callback)this.#beforeDisable.delete(original.name);
        };
      };
      module={...original,inject:original.inject.filter(name=>name!=='turnMcp'),apply:ctx=>original.apply(new Proxy(ctx,{
        get(target,key,receiver){
          if(key==='turnMcp')return turnMcp;
          if(key==='disableSelf')return disable;
          if(key==='beforeDisable')return beforeDisable;
          return Reflect.get(target,key,receiver);
        }
      }))};
    }
    const fiber=this.ctx.plugin(module);
    try{await fiber;}catch(error){await fiber.dispose();throw error;}
    // Every service is provided up front, so a plugin still waiting is asking for one that does not exist.
    if(fiber.state!==ACTIVE){await fiber.dispose();throw Error(`插件 ${fiber.name} 缺少依赖`);}
    return fiber;
  }
  // A route answers {status,data} as JSON, or {status,body,headers} for other content; request carries the URL.
  async handleRoute(auth,method,path,read,request){
    const current=this.routes.get(path);
    if(current?.immediate&&current.auth===auth)return current.handler(method,read,request);
    if(auth==='custom'&&current?.auth==='hub')return null;
    await this.queue;
    const route=this.routes.get(path);
    return route?.auth===auth?route.handler(method,read,request):null;
  }
  handle(method,path,read,request={}){return this.handleRoute('hub',method,path,read,request);}
  handleCustom(method,path,read,request={}){return this.handleRoute('custom',method,path,read,request);}
  skipsMutationCount(method,path,{remote=false}={}){
    const route=this.routes.get(path);
    return !!method&&!!route?.skipMutationCount&&(!remote||route.auth!=='custom');
  }
  close(){
    this.voice.close();
    return this.closing??=(this.queue=this.queue.then(async()=>{
      try{
        for(const loaded of this.loaded.values())await loaded.fiber?.dispose();
        for(const entry of this.packages.values())await entry.fiber?.dispose();
        for(const entry of this.users.entries.values())await entry.fiber?.dispose();
      }finally{
        this.loaded.clear();
        this.packages.clear();
        this.users.entries.clear();
        if(this.uis.size){this.uis.clear();this.uiVersion++;}
        if(this.tempDataDir)await rm(this.tempDataDir,{recursive:true,force:true});
        this.onUiChange?.(this.listUi());
      }
    }));
  }
}
