// Build a portable source tree from the explicitly listed runtime modules.
// Reuse the lockfile so preparing this tool never updates StarPort dependencies.
import {copyFileSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
const project=fileURLToPath(new URL('../../',import.meta.url));
const read=name=>JSON.parse(readFileSync(join(project,name),'utf8'));

const entries=['LICENSE','apps/background-agent/main.mjs','apps/background-agent/server.mjs',
  'apps/background-agent/operator.mjs','apps/background-agent/panel.cs','apps/background-agent/README.md','src/net-proxy.mjs',
  'apps/background-agent/local-ocr.mjs','apps/background-agent/local-ocr.ps1',
  'apps/background-agent/practice.mjs','apps/background-agent/practice.html','apps/background-agent/practice.ollama.mjs',
  ...['agent-gateway.mjs','web-tab.mjs','maa-driver.mjs','maa-runtime.mjs','maa.ps1','maa-worker.cs',
    'windows-native.cs','uia-actions.cs','uia-tables.cs','native-items.cs','code-editor.cs','office.cs','licenses/LGPL-3.0-only.txt',
    ...['manifest.json','worker.js','page.js','popup.html','popup.css','popup.js','share.js','live.html','live.js'].map(x=>'browser/'+x),
  ].map(x=>'src/computer-use/'+x)];
export function standalonePackages(){
  const base=read('package.json');
  const dependencies=Object.fromEntries(['@modelcontextprotocol/sdk','sharp'].map(name=>[name,base.dependencies[name]]));
  const manifest={name:'windows-background',version:'0.3.0',type:'module',private:true,
    license:'MIT',engines:{node:'>=24.2.0'},scripts:{start:'node apps/background-agent/main.mjs'},dependencies};
  const source=read('package-lock.json').packages;
  const packages={'':manifest};
  function add(parent){
    const entry=packages[parent];
    for(const name of Object.keys({...entry.dependencies,...entry.optionalDependencies,...entry.peerDependencies})){
      let at=parent,target;
      while(true){
        const path=(at?at+'/':'')+'node_modules/'+name;
        if(source[path]){target=path;break;}
        if(!at)break;
        at=at.includes('/node_modules/')?at.slice(0,at.lastIndexOf('/node_modules/')):'';
      }
      if(!target){
        if(entry.peerDependenciesMeta?.[name]?.optional||entry.optionalDependencies?.[name])continue;
        throw Error('Missing dependency '+name);
      }
      if(packages[target])continue;
      const pkg=source[target];
      if(!pkg.integrity||!pkg.resolved?.startsWith('https://registry.npmjs.org/'))throw Error('Unexpected source for '+name);
      packages[target]=pkg;
      add(target);
    }
  }
  add('');
  return {manifest,lock:{name:manifest.name,version:manifest.version,lockfileVersion:3,requires:true,packages}};
}
export function assemble(directory){
  if(!directory)throw Error('Pass a new output directory.');
  const dest=resolve(directory);
  const {manifest,lock}=standalonePackages();
  mkdirSync(dest);
  for(const name of entries){
    const target=join(dest,name);
    mkdirSync(dirname(target),{recursive:true});
    copyFileSync(join(project,name),target,1);
  }
  const output=(name,data)=>writeFileSync(join(dest,name),JSON.stringify(data,null,2)+'\n',{flag:'wx'});
  output('package.json',manifest);
  output('package-lock.json',lock);
  const showConfig=(flag,help)=>['@echo off','setlocal DisableDelayedExpansion','chcp 65001 >nul',
    'set "NODE=node.exe"','if exist "%~dp0runtime\\node.exe" set "NODE=%~dp0runtime\\node.exe"',
    '"%NODE%" "%~dp0apps\\background-agent\\main.mjs" '+flag,
    'echo.','echo '+help+' No settings were changed.','pause',''].join('\r\n');
  writeFileSync(join(dest,'show-config.cmd'),showConfig('--config','Merge the JSON above into your MCP client.'),{flag:'wx'});
  writeFileSync(join(dest,'show-controls.cmd'),showConfig('--config --controls-only','Controls only. No screenshots. Merge the JSON above into your MCP client.'),{flag:'wx'});
  writeFileSync(join(dest,'show-ocr.cmd'),showConfig('--config --local-ocr','Use local OCR. Check labels before acting.'),{flag:'wx'});
  writeFileSync(join(dest,'show-codex.cmd'),showConfig('--config-codex','Merge the TOML above into your Codex config.toml.'),{flag:'wx'});
  for(const [name,option] of [['start-demo.cmd',''],['practice-page.cmd',' --page-only'],['ollama-demo.cmd',' --ollama qwen3.5:4b']]){
    const launch=['@echo off','setlocal DisableDelayedExpansion','chcp 65001 >nul','set "NODE=node.exe"',
      'if exist "%~dp0runtime\\node.exe" set "NODE=%~dp0runtime\\node.exe"',
      '"%NODE%" "%~dp0apps\\background-agent\\practice.mjs"'+option,
      'set "CODE=%ERRORLEVEL%"','echo.','pause','exit /b %CODE%',''].join('\r\n');
    writeFileSync(join(dest,name),launch,{flag:'wx'});
  }
  copyFileSync(join(dest,'apps/background-agent/README.md'),join(dest,'README.md'),1);
  for(const entry of ['SKILL.md','agents/openai.yaml']){
    const path=join('skills','windows-background',entry);
    mkdirSync(dirname(join(dest,path)),{recursive:true});
    copyFileSync(join(project,'apps/background-agent',path),join(dest,path),1);
  }
  return dest;
}
if(import.meta.main)console.log(assemble(process.argv[2]));
