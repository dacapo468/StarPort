import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';

const packages={claude:'@anthropic-ai/claude-code',codex:'@openai/codex',grok:'@xai-official/grok',qwen:'@qwen-code/qwen-code',codebuddy:'@tencent-ai/codebuddy-code',qoder:'@qoder-ai/qodercli',mcode:'@minimax-ai/code'};
const acpPackages={opencode:['opencode-ai','@opencode/cli'],copilot:['@github/copilot']};
const isFile=file=>{try{return statSync(file).isFile();}catch{return false;}};

function within(directory,file){
  const path=relative(directory,file);
  return path&&path!=='..'&&!path.startsWith('..'+sep)&&!isAbsolute(path);
}

function mcodePackageRuntime(packageDir,node,release){
  try{
    const dir=realpathSync(packageDir);
    if(release&&!within(release,dir))return null;
    const manifest=realpathSync(join(dir,'package.json'));
    if(!within(dir,manifest))return null;
    const pkg=JSON.parse(readFileSync(manifest,'utf8'));
    const bin=typeof pkg.bin==='string'?pkg.bin:pkg.bin?.mcode;
    if(pkg.name!==packages.mcode||typeof bin!=='string')return null;
    const entry=realpathSync(resolve(dir,bin));
    if(within(dir,entry)&&/\.[cm]?js$/i.test(entry)&&isFile(entry))return {command:node,prefixArgs:[entry]};
  }catch{}
  return null;
}

function mcodeReleaseRuntime(root,onPath,releaseDir){
  try{
    const realRoot=realpathSync(root);
    const releases=realpathSync(join(realRoot,'releases'));
    if(!within(realRoot,releases))return null;
    const version=releaseDir?basename(releaseDir):readFileSync(join(realRoot,'current'),'utf8').trim();
    if(!/^[0-9A-Za-z][0-9A-Za-z._-]*$/.test(version)||version.endsWith('.'))return null;
    const release=realpathSync(join(releases,version));
    if(!within(releases,release)||!statSync(release).isDirectory())return null;
    let node;
    const windowsLauncher=join(release,'.mcode-launcher.cmd');
    if(isFile(windowsLauncher)){
      const path=/^"([^"\r\n]+[\\/]node\.exe)"\s+"/im.exec(readFileSync(windowsLauncher,'utf8'))?.[1];
      if(path&&isAbsolute(path)&&isFile(path))node=path;
    }
    const command=node||onPath('node',true)||process.execPath;
    return mcodePackageRuntime(join(release,'node_modules',packages.mcode),command,release)||
      mcodePackageRuntime(join(release,'lib','node_modules',packages.mcode),command,release);
  }catch{return null;}
}

function discoverMcode(override,onPath,searchPath,home){
  const node=()=>onPath('node',true)||process.execPath;
  const command=override.command&&(isAbsolute(override.command)?override.command:onPath(override.command));
  const managed=resolve(home,'.minimax-code');
  const managedRoot=file=>{
    const dir=dirname(file);
    return basename(dir)==='bin'?dirname(dir):dir;
  };
  const runtimeFor=file=>{
    if(!isFile(file))return null;
    const dir=dirname(file);
    const root=managedRoot(file);
    if(basename(dirname(root)).toLowerCase()==='releases')
      return mcodeReleaseRuntime(dirname(dirname(root)),onPath,root);
    if(existsSync(join(root,'current'))||existsSync(join(root,'releases'))&&basename(root)==='.minimax-code')
      return mcodeReleaseRuntime(root,onPath);
    const packageDir=join(dir,'node_modules',packages.mcode);
    if(existsSync(packageDir))return mcodePackageRuntime(packageDir,node());
    const globalPackage=join(dirname(dir),'lib','node_modules',packages.mcode);
    if(basename(dir)==='bin'&&existsSync(globalPackage))return mcodePackageRuntime(globalPackage,node());
    if(!/\.(?:cmd|bat|ps1)$/i.test(file))return {command:file,prefixArgs:[]};
    return null;
  };
  if(override.command){
    const runtime=command&&runtimeFor(command);
    return runtime&&{...runtime,prefixArgs:[...runtime.prefixArgs,...(override.prefixArgs||[])]};
  }
  const fromPath=onPath('mcode');
  if(fromPath&&relative(managed,managedRoot(fromPath))){
    const runtime=runtimeFor(fromPath);
    if(runtime)return runtime;
  }
  const release=mcodeReleaseRuntime(managed,onPath);
  if(release)return release;
  const npmDirs=new Set([...searchPath.split(delimiter).map(dir=>dir.replace(/^"|"$/g,'')),
    ...(process.platform==='win32'?[join(process.env.APPDATA||join(home,'AppData','Roaming'),'npm')]:[])]);
  for(const dir of npmDirs){
    if(!isAbsolute(dir)||!relative(managed,managedRoot(join(dir,"mcode"))))continue;
    const runtime=mcodePackageRuntime(join(dir,'node_modules',packages.mcode),node());
    if(runtime)return runtime;
  }
  return null;
}

// npm's Windows wrapper identifies a concrete program. Resolve it without invoking cmd.exe.
export function windowsNpmRuntime(shim,onPath,packageId){
  if(!/\.cmd$/i.test(shim))return null;
  const runtime=runtimeFromNpmShim(shim,name=>onPath(name,true));
  if(runtime)return runtime;
  // Node's own npx.cmd sets its paths through variables, so read its layout directly.
  if(basename(shim).toLowerCase()==='npx.cmd'){
    const dir=dirname(shim),cli=join(dir,'node_modules','npm','bin','npx-cli.js'),node=join(dir,'node.exe');
    if(isFile(cli))return {command:isFile(node)?node:onPath('node',true)||process.execPath,prefixArgs:[cli]};
  }
  if(acpPackages[packageId]&&basename(shim).toLowerCase()===packageId+'.cmd')
    return acpNpmRuntime(packageId,dirname(shim),onPath);
  if(packages[packageId]&&basename(shim).toLowerCase()===packageId+'.cmd')return npmRuntime(packageId,dirname(shim));
  return null;
}

function runtimeFromNpmShim(shim,onPath){
  try {
    const source=readFileSync(shim,'utf8');
    const match=/"%(?:dp0%|~dp0)[\\/]?(node_modules[\\/][^"%\r\n]+)"\s+%\*/i.exec(source);
    if(!match)return null;
    const dir=dirname(shim),entry=resolve(dir,normalize(match[1]));
    if(!entry.toLowerCase().startsWith(join(dir,'node_modules').toLowerCase()+sep)||!isFile(entry))return null;
    if(/\.exe$/i.test(entry))return {command:entry,prefixArgs:[]};
    if(!/\.[cm]?js$/i.test(entry))return null;
    const local=join(dir,'node.exe');
    const node=isFile(local)?local:onPath('node')||process.execPath;
    return {command:node,prefixArgs:[entry]};
  }catch{return null;}
}

function npmRuntime(id,dir){
  const packageDir=join(dir,'node_modules',packages[id]);
  try{
    const manifest=JSON.parse(readFileSync(join(packageDir,'package.json'),'utf8'));
    const bin=typeof manifest.bin==='string'?manifest.bin:manifest.bin?.[id]??(id==='qoder'?manifest.bin?.qodercli:null);
    if(manifest.name!==packages[id]||typeof bin!=='string')return null;
    const entry=resolve(packageDir,bin);
    if(!entry.toLowerCase().startsWith(resolve(packageDir).toLowerCase()+sep)||!isFile(entry))return null;
    if(/\.exe$/i.test(entry))return {command:entry,prefixArgs:[]};
    return {command:process.execPath,prefixArgs:[entry]};
  }catch{return null;}
}

function installedZcode(root,node){
  try{
    const releases=readdirSync(root,{withFileTypes:true}).filter(entry=>entry.isDirectory()&&/^ZCode-v\d+\.\d+\.\d+$/i.test(entry.name))
      .sort((a,b)=>b.name.localeCompare(a.name,'en',{numeric:true}));
    for(const release of releases){
      const pkg=join(root,release.name,'apps','zcode-cli','packages','cli');
      try{
        const manifest=JSON.parse(readFileSync(join(pkg,'package.json'),'utf8'));
        const bin=typeof manifest.bin==='string'?manifest.bin:manifest.bin?.zcode;
        if(manifest.name!=='@zcode/cli'||typeof bin!=='string')continue;
        const entry=resolve(pkg,bin);
        if(entry.startsWith(pkg+sep)&&/\.[cm]?js$/i.test(entry)&&isFile(entry))return {command:node,prefixArgs:[entry]};
      }catch{}
    }
  }catch{}
  return null;
}

function zcodeRuntime(shim){
  try{
    // Install-AiCli.ps1 generates this shim. Resolve its two paths and spawn Node directly.
    const match=/^"([^"\r\n]+[\\/]node\.exe)"\s+"([^"\r\n]+[\\/]zcode\.cjs)"\s+%\*\s*$/im.exec(readFileSync(shim,'utf8'));
    if(match&&isAbsolute(match[1])&&isAbsolute(match[2])){
      const node=isFile(match[1])?match[1]:process.execPath;
      const managed=/^(.*[\\/]AI-CLI)[\\/]ZCode-v\d+\.\d+\.\d+[\\/]apps[\\/]zcode-cli[\\/]packages[\\/]cli[\\/]dist[\\/]zcode\.cjs$/i.exec(match[2]);
      const installed=managed&&installedZcode(managed[1],node);
      if(installed)return installed;
      if(isFile(match[2]))return {command:node,prefixArgs:[match[2]]};
    }
  }catch{}
  return null;
}

function acpNpmRuntime(id,dir,onPath){
  for(const name of acpPackages[id]||[]){
    try{
      const pkg=realpathSync(join(dir,'node_modules',name));
      const manifest=JSON.parse(readFileSync(join(pkg,'package.json'),'utf8'));
      const bin=typeof manifest.bin==='string'?manifest.bin:manifest.bin?.[id];
      if(manifest.name!==name||typeof bin!=='string')continue;
      const entry=realpathSync(resolve(pkg,bin));
      if(!within(pkg,entry)||!isFile(entry))continue;
      if(/\.exe$/i.test(entry))return {command:entry,prefixArgs:[]};
      if(/\.[cm]?js$/i.test(entry)||/^#![^\r\n]*\bnode\b/.test(readFileSync(entry,'utf8').slice(0,120)))
        return {command:onPath('node',true)||process.execPath,prefixArgs:[entry]};
    }catch{}
  }
  return null;
}

function discoverNewAcp(id,override,onPath,searchPath,home){
  const windows=process.platform==='win32';
  const name=id;
  const runtimeFor=file=>{
    if(!file||!isFile(file))return null;
    if(!windows||!/\.(cmd|bat|ps1)$/i.test(file))return {command:file,prefixArgs:[]};
    return windowsNpmRuntime(file,onPath,id);
  };
  if(override.command){
    const command=isAbsolute(override.command)?override.command:onPath(override.command);
    const runtime=runtimeFor(command);
    return runtime?{...runtime,prefixArgs:[...runtime.prefixArgs,...(override.prefixArgs||[])]}:null;
  }
  const fromPath=runtimeFor(onPath(name))||(windows&&runtimeFor(onPath(name,true)));
  if(fromPath)return fromPath;
  const names=[name];
  const dirs=[join(home,'.local','bin'),...(id==='opencode'?[join(home,'.opencode','bin')]:[])];
  for(const dir of dirs)for(const candidate of names){
    const runtime=runtimeFor(join(dir,candidate+(windows?'.exe':'')));
    if(runtime)return runtime;
  }
  const npmDirs=new Set([...searchPath.split(delimiter).map(dir=>dir.replace(/^"|"$/g,'')),
    ...(windows?[join(process.env.APPDATA||join(home,'AppData','Roaming'),'npm')]:[])]);
  for(const dir of npmDirs){
    if(!isAbsolute(dir))continue;
    const runtime=(windows&&runtimeFor(join(dir,name+'.cmd')))||acpNpmRuntime(id,dir,onPath)||
      acpNpmRuntime(id,join(dirname(dir),'lib'),onPath);
    if(runtime)return runtime;
  }
  return null;
}

export function discoverNativeCli(id,override,onPath,searchPath=process.env.PATH||''){
  const windows=process.platform==='win32';
  const home=homedir();
  if(Object.hasOwn(acpPackages,id))return discoverNewAcp(id,override,onPath,searchPath,home);
  if(id==='mcode')return discoverMcode(override,onPath,searchPath,home);
  const qodercnBinary=id==='qodercn'&&[
    process.env.QODERCN_CLI_BIN,onPath('qoderclicn',true),onPath('qodercn',true),
    join(home,'.local','bin',windows?'qoderclicn.exe':'qoderclicn'),
    join(home,'.local','bin',windows?'qodercn.exe':'qodercn'),
    join(home,'.qoder-cn','bin','qoderclicn',windows?'qoderclicn.exe':'qoderclicn')
  ].find(file=>file&&isAbsolute(file)&&isFile(file)&&(!windows||/\.exe$/i.test(file)));
  const qoderBinary=id==='qoder'&&[
    process.env.QODER_CLI_BIN,onPath('qoder',true),onPath('qodercli',true),
    join(home,'.local','bin',windows?'qoder.exe':'qoder'),
    join(home,'.qoder','bin','qodercli',windows?'qodercli.exe':'qodercli')
  ].find(file=>file&&isAbsolute(file)&&isFile(file)&&(!windows||/\.exe$/i.test(file)));
  if(override.command){
    const command=isAbsolute(override.command)?override.command:onPath(override.command);
    if(!command||!isFile(command))return null;
    if(windows&&/\.(cmd|bat|ps1)$/i.test(command)){
      const npm=windowsNpmRuntime(command,onPath);
      if(npm)return {...npm,prefixArgs:[...npm.prefixArgs,...(override.prefixArgs||[])]};
      if(id==='qodercn'){
        try{
          if(qodercnBinary&&/qodercn-dispatcher\.ps1/i.test(readFileSync(command,'utf8')))
            return {command:qodercnBinary,prefixArgs:override.prefixArgs||[]};
        }catch{}
        return null;
      }
      if(id==='qoder'){
        const runtime=npmRuntime(id,dirname(command));
        if(runtime)return {...runtime,prefixArgs:[...runtime.prefixArgs,...(override.prefixArgs||[])]};
        // The native Windows installer adds a dispatcher shim to PATH.
        try{
          if(qoderBinary&&/qoder-dispatcher\.ps1/i.test(readFileSync(command,'utf8')))
            return {command:qoderBinary,prefixArgs:override.prefixArgs||[]};
        }catch{}
        return null;
      }
      const runtime=id==='zcode'?zcodeRuntime(command):packages[id]?npmRuntime(id,dirname(command)):null;
      return runtime&&{...runtime,prefixArgs:[...runtime.prefixArgs,...(override.prefixArgs||[])]};
    }
    if(id==='qodercn'&&windows&&!/\.exe$/i.test(command))return null;
    return {command,prefixArgs:override.prefixArgs||[]};
  }
  if(qodercnBinary)return {command:qodercnBinary,prefixArgs:[]};
  if(qoderBinary)return {command:qoderBinary,prefixArgs:[]};
  const command=onPath(id);
  if(command){
    if(!windows||!/\.(cmd|bat|ps1)$/i.test(command))return {command,prefixArgs:[]};
    const runtime=windowsNpmRuntime(command,name=>onPath(name,true))||
      (id==='zcode'?zcodeRuntime(command):packages[id]?npmRuntime(id,dirname(command)):null);
    if(runtime)return runtime;
  }
  if(id==='kimi'){
    const file=join(home,'.kimi-code','bin',windows?'kimi.exe':'kimi');
    if(isFile(file))return {command:file,prefixArgs:[]};
  }
  if(!windows)return null;
  if(id==='grok'){
    const file=join(process.env.GROK_HOME||join(home,'.grok'),'bin','grok.exe');
    if(isFile(file))return {command:file,prefixArgs:[]};
  }
  const appData=process.env.APPDATA||join(home,'AppData','Roaming');
  const dirs=new Set([...searchPath.split(delimiter).map(dir=>dir.replace(/^"|"$/g,'')),join(appData,'npm')]);
  for(const dir of dirs){
    if(!isAbsolute(dir))continue;
    if(id==='qodercn'){
      for(const name of ['qodercn.cmd','qoderclicn.cmd','qoder-cn.cmd']){
        const runtime=windowsNpmRuntime(join(dir,name),onPath);
        if(runtime)return runtime;
      }
      continue;
    }
    let shim=join(dir,id+'.cmd');
    if(!existsSync(shim)&&id==='qoder')shim=join(dir,'qodercli.cmd');
    if(!existsSync(shim))continue;
    const runtime=windowsNpmRuntime(shim,name=>onPath(name,true))||(id==='zcode'?zcodeRuntime(shim):packages[id]?npmRuntime(id,dir):null);
    if(runtime)return runtime;
  }
  return null;
}
