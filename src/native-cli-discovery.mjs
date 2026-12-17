import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { wingetLinks } from './windows-provider-path.mjs';

const packages={claude:'@anthropic-ai/claude-code',codex:'@openai/codex',grok:'@xai-official/grok',kimi:'@moonshot-ai/kimi-code',qwen:'@qwen-code/qwen-code',codebuddy:'@tencent-ai/codebuddy-code',qoder:'@qoder-ai/qodercli',qodercn:'@qodercn-ai/qoderclicn',mcode:'@minimax-ai/code'};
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
    }else if(process.platform!=='win32'){
      const launcher=join(release,'.mcode-launcher');
      if(isFile(launcher)){
        const path=/^node='([^'\r\n]+\/node)'$/m.exec(readFileSync(launcher,'utf8'))?.[1];
        if(path&&isAbsolute(path)&&isFile(path))node=path;
      }
      const managed=join(realRoot,'runtime','node','bin','node');
      if(!node&&isFile(managed))node=managed;
    }
    const command=node||onPath('node',true)||process.execPath;
    return mcodePackageRuntime(join(release,'node_modules',packages.mcode),command,release)||
      mcodePackageRuntime(join(release,'lib','node_modules',packages.mcode),command,release);
  }catch{return null;}
}

function* mcodeRuntimes(override,onPath,searchPath,home,allOnPath){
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
    if(runtime)yield {...runtime,prefixArgs:[...runtime.prefixArgs,...(override.prefixArgs||[])]};
    return;
  }
  for(const fromPath of allOnPath('mcode')){
    if(!relative(managed,managedRoot(fromPath)))continue;
    const runtime=runtimeFor(fromPath);
    if(runtime)yield runtime;
  }
  const release=mcodeReleaseRuntime(managed,onPath);
  if(release)yield release;
  const installDir=process.env.MCODE_INSTALL_DIR;
  if(installDir&&isAbsolute(installDir)){
    const custom=mcodeReleaseRuntime(installDir,onPath);
    if(custom)yield custom;
  }
  const npmDirs=new Set([...searchPath.split(delimiter).map(dir=>dir.replace(/^"|"$/g,'')),
    ...(process.platform==='win32'?[join(process.env.APPDATA||join(home,'AppData','Roaming'),'npm')]:[])]);
  for(const dir of npmDirs){
    if(!isAbsolute(dir)||!relative(managed,managedRoot(join(dir,"mcode"))))continue;
    const runtime=mcodePackageRuntime(join(dir,'node_modules',packages.mcode),node());
    if(runtime)yield runtime;
  }
}

// npm's Windows wrapper identifies a concrete program. Resolve it without invoking cmd.exe.
export function windowsNpmRuntime(shim,onPath,packageId){
  if(!/\.cmd$/i.test(shim))return null;
  if(packageId==='qwen'){
    const standalone=qwenStandaloneRuntime(shim);
    if(standalone)return standalone;
  }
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

function qwenStandaloneRuntime(shim){
  if(basename(shim).toLowerCase()!=='qwen.cmd'||!isFile(shim))return null;
  try{
    // The installer generates a small wrapper around the archive's own launcher.
    const wrapper=/^\s*@echo off[ \t]*\r?\n[ \t]*call "([^"\r\n]+[\\/]bin[\\/]qwen\.cmd)" %\*\s*$/i.exec(readFileSync(shim,'utf8'));
    const launcher=wrapper?wrapper[1]:shim;
    if(!isAbsolute(launcher)||basename(dirname(launcher)).toLowerCase()!=='bin'||!isFile(launcher))return null;
    const root=realpathSync(join(dirname(launcher),'..'));
    const node=realpathSync(join(root,'node','node.exe'));
    const entry=realpathSync(join(root,'lib','cli.js'));
    const manifest=JSON.parse(readFileSync(join(root,'manifest.json'),'utf8'));
    if(manifest.name===packages.qwen&&within(root,node)&&within(root,entry)&&isFile(node)&&isFile(entry))
      return {command:node,prefixArgs:[entry]};
  }catch{}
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
    const aliases={qoder:'qodercli',qodercn:'qoderclicn'};
    const bin=typeof manifest.bin==='string'?manifest.bin:manifest.bin?.[id]??manifest.bin?.[aliases[id]];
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

function* newAcpRuntimes(id,override,onPath,searchPath,home,allOnPath){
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
    if(runtime)yield {...runtime,prefixArgs:[...runtime.prefixArgs,...(override.prefixArgs||[])]};
    return;
  }
  for(const file of allOnPath(name)){
    const runtime=runtimeFor(file);
    if(runtime)yield runtime;
  }
  if(windows){
    const executable=runtimeFor(onPath(name,true));
    if(executable)yield executable;
  }
  const names=[name];
  const dirs=[join(home,'.local','bin'),...(id==='opencode'?[join(home,'.opencode','bin')]:[])];
  for(const dir of dirs)for(const candidate of names){
    const runtime=runtimeFor(join(dir,candidate+(windows?'.exe':'')));
    if(runtime)yield runtime;
  }
  const npmDirs=new Set([...searchPath.split(delimiter).map(dir=>dir.replace(/^"|"$/g,'')),
    ...(windows?[join(process.env.APPDATA||join(home,'AppData','Roaming'),'npm')]:[])]);
  for(const dir of npmDirs){
    if(!isAbsolute(dir))continue;
    if(windows){
      const runtime=runtimeFor(join(dir,name+'.cmd'));
      if(runtime)yield runtime;
    }
    for(const base of [dir,join(dirname(dir),'lib')]){
      const runtime=acpNpmRuntime(id,base,onPath);
      if(runtime)yield runtime;
    }
  }
  if(windows){
    const local=process.env.LOCALAPPDATA||join(home,'AppData','Local');
    const dirs=wingetLinks(local);
    if(id==='copilot'){
      dirs.unshift(join(local,'GitHubCopilotCLI'));
      // WinGet can put the package directory on PATH without creating a link.
      for(const base of [local,process.env.ProgramFiles]){
        if(base&&isAbsolute(base))dirs.push(join(base,'Microsoft','WinGet','Packages',
          'GitHub.Copilot_Microsoft.Winget.Source_8wekyb3d8bbwe'));
      }
    }
    for(const dir of dirs){
      if(!isAbsolute(dir))continue;
      const runtime=runtimeFor(join(dir,name+'.exe'));
      if(runtime)yield runtime;
    }
  }
}

export function discoverNativeCli(id,override,onPath,searchPath=process.env.PATH||''){
  return nativeCliRuntimes(id,override,onPath,searchPath).next().value??null;
}

export function* nativeCliRuntimes(id,override,onPath,searchPath,allOnPath=(name,executableOnly)=>{
  const file=onPath(name,executableOnly);
  return file?[file]:[];
}){
  const windows=process.platform==='win32';
  const home=homedir();
  const local=process.env.LOCALAPPDATA||join(home,'AppData','Local');
  if(Object.hasOwn(acpPackages,id))return yield* newAcpRuntimes(id,override,onPath,searchPath,home,allOnPath);
  if(id==='mcode')return yield* mcodeRuntimes(override,onPath,searchPath,home,allOnPath);
  const qodercnBinaries=id==='qodercn'?[
    process.env.QODERCN_CLI_BIN,...allOnPath('qoderclicn',true),...allOnPath('qodercn',true),
    join(home,'.local','bin',windows?'qoderclicn.exe':'qoderclicn'),
    join(home,'.local','bin',windows?'qodercn.exe':'qodercn'),
    join(home,'.qoder-cn','bin',windows?'qoderclicn.exe':'qoderclicn'),
    join(home,'.qoder-cn','bin','qoderclicn',windows?'qoderclicn.exe':'qoderclicn')
  ]:[];
  const qoderBinaries=id==='qoder'?[
    process.env.QODER_CLI_BIN,...allOnPath('qoder',true),...allOnPath('qodercli',true),
    join(home,'.local','bin',windows?'qoder.exe':'qoder'),
    join(home,'.local','bin',windows?'qodercli.exe':'qodercli'),
    join(home,'.qoder','bin',windows?'qodercli.exe':'qodercli'),
    join(home,'.qoder','bin','qodercli',windows?'qodercli.exe':'qodercli')
  ]:[];
  const binaries=[...qodercnBinaries,...qoderBinaries].filter(file=>file&&isAbsolute(file)&&isFile(file)&&(!windows||/\.exe$/i.test(file)));
  if(override.command){
    const [binary]=binaries;
    const command=isAbsolute(override.command)?override.command:onPath(override.command);
    if(!command||!isFile(command))return;
    if(windows&&/\.(cmd|bat|ps1)$/i.test(command)){
      const npm=windowsNpmRuntime(command,onPath,id);
      if(npm){yield {...npm,prefixArgs:[...npm.prefixArgs,...(override.prefixArgs||[])]};return;}
      if(id==='qodercn'){
        try{
          if(binary&&/qodercn-dispatcher\.ps1/i.test(readFileSync(command,'utf8')))
            yield {command:binary,prefixArgs:override.prefixArgs||[]};
        }catch{}
        return;
      }
      if(id==='qoder'){
        const runtime=npmRuntime(id,dirname(command));
        if(runtime){yield {...runtime,prefixArgs:[...runtime.prefixArgs,...(override.prefixArgs||[])]};return;}
        // The native Windows installer adds a dispatcher shim to PATH.
        try{
          if(binary&&/qoder-dispatcher\.ps1/i.test(readFileSync(command,'utf8')))
            yield {command:binary,prefixArgs:override.prefixArgs||[]};
        }catch{}
        return;
      }
      const runtime=id==='zcode'?zcodeRuntime(command):packages[id]?npmRuntime(id,dirname(command)):null;
      if(runtime)yield {...runtime,prefixArgs:[...runtime.prefixArgs,...(override.prefixArgs||[])]};
      return;
    }
    if(id!=='qodercn'||!windows||/\.exe$/i.test(command))yield {command,prefixArgs:override.prefixArgs||[]};
    return;
  }
  for(const command of binaries)yield {command,prefixArgs:[]};
  const alias=id==='qoder'?'qodercli':id==='qodercn'?'qoderclicn':null;
  const paths=[...allOnPath(id)];
  if(alias)paths.push(...allOnPath(alias));
  for(const command of paths){
    if(!windows||!/\.(cmd|bat|ps1)$/i.test(command)){
      yield {command,prefixArgs:[]};
      continue;
    }
    const runtime=windowsNpmRuntime(command,onPath,id)||
      (id==='zcode'?zcodeRuntime(command):packages[id]?npmRuntime(id,dirname(command)):null);
    if(runtime)yield runtime;
  }
  // Ordinary discovery keeps its executable fallback after an unusable PATH shim.
  if(windows&&paths.length){
    const executable=onPath(id,true);
    if(executable)yield {command:executable,prefixArgs:[]};
  }
  if(id==='kimi'){
    const root=process.env.KIMI_INSTALL_DIR;
    for(const dir of [root,join(home,'.kimi-code')]){
      if(!dir||!isAbsolute(dir))continue;
      const file=join(dir,'bin',windows?'kimi.exe':'kimi');
      if(isFile(file))yield {command:file,prefixArgs:[]};
    }
  }
  if(id==='grok'){
    const dir=process.env.GROK_HOME||join(home,'.grok');
    const file=join(dir,'bin',windows?'grok.exe':'grok');
    if(isAbsolute(file)&&isFile(file))yield {command:file,prefixArgs:[]};
  }
  if(!windows){
    const file=join(home,'.local','bin',id);
    if(isFile(file))yield {command:file,prefixArgs:[]};
    return;
  }
  const appData=process.env.APPDATA||join(home,'AppData','Roaming');
  const dirs=new Set([...searchPath.split(delimiter).map(dir=>dir.replace(/^"|"$/g,'')),join(appData,'npm')]);
  for(const dir of dirs){
    if(!isAbsolute(dir))continue;
    if(id==='qodercn'){
      for(const name of ['qodercn.cmd','qoderclicn.cmd','qoder-cn.cmd']){
        const shim=join(dir,name);
        const runtime=isFile(shim)&&(windowsNpmRuntime(shim,onPath,id)||npmRuntime(id,dir));
        if(runtime)yield runtime;
      }
      continue;
    }
    let shim=join(dir,id+'.cmd');
    if(!existsSync(shim)&&id==='qoder')shim=join(dir,'qodercli.cmd');
    if(!existsSync(shim))continue;
    const runtime=windowsNpmRuntime(shim,onPath,id)||(id==='zcode'?zcodeRuntime(shim):packages[id]?npmRuntime(id,dir):null);
    if(runtime)yield runtime;
  }
  if(id==='qwen'){
    const base=process.env.QWEN_INSTALL_ROOT||join(local,'qwen-code');
    const shims=[
      process.env.QWEN_INSTALL_BIN_DIR&&join(process.env.QWEN_INSTALL_BIN_DIR,'qwen.cmd'),
      isAbsolute(base)&&join(base,'bin','qwen.cmd'),
      process.env.QWEN_INSTALL_LIB_DIR&&join(process.env.QWEN_INSTALL_LIB_DIR,'bin','qwen.cmd'),
      isAbsolute(base)&&join(base,'qwen-code','bin','qwen.cmd')
    ];
    for(const shim of shims){
      if(!shim||!isAbsolute(shim))continue;
      const runtime=qwenStandaloneRuntime(shim);
      if(runtime)yield runtime;
    }
  }
  for(const dir of wingetLinks(local)){
    const file=join(dir,id+'.exe');
    if(isFile(file))yield {command:file,prefixArgs:[]};
  }
}
