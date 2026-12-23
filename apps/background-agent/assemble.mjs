// Build a portable source tree from the explicitly listed runtime modules.
// Reuse the lockfile so preparing this tool never updates StarPort dependencies.
import {version} from './version.mjs';
import {copyFileSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
const project=fileURLToPath(new URL('../../',import.meta.url));
const read=name=>JSON.parse(readFileSync(join(project,name),'utf8'));

const standalone=read('package.json').name==='quiet-use';
const rootFiles={'LICENSE':'LICENSE',
  'README.md':'README.md','README.zh-CN.md':'README.zh-CN.md','SECURITY.md':'SECURITY.md',
  'CONTRIBUTING.md':'CONTRIBUTING.md','THIRD_PARTY.md':'THIRD_PARTY.md','CHANGELOG.md':'CHANGELOG.md',
  'ci.yml':'.github/workflows/check.yml','gitignore':'.gitignore','gitattributes':'.gitattributes',
  'build.py':'scripts/build.py','validation.md':'docs/validation.md',
  ...Object.fromEntries(['mail.html','sheet.html','preview.mjs','package.json','package-lock.json'].map(
    name=>['scenarios/'+name,'examples/scenarios/'+name])),
};
const entries=[
  ...['assemble.mjs','guided.js','start.mjs','welcome.html'].map(x=>'apps/background-agent/'+x),
  ...['background-agent.test.mjs','background-browser.test.mjs','background-start.test.mjs',
    'background-extension-fixture.mjs','edge-session.mjs'].map(x=>'tests/'+x),
  'scripts/release/dependency-notices.mjs',
  ...['GPL-3.0.txt','LGPL-3.0.txt','sharp-libvips-v1.3.5-NOTICES.md'].map(x=>'scripts/release/licenses/'+x),
  'apps/background-agent/version.mjs','apps/background-agent/main.mjs','apps/background-agent/server.mjs',
  'apps/background-agent/operator.mjs','apps/background-agent/panel.cs','apps/background-agent/README.md','src/net-proxy.mjs',
  'apps/background-agent/local-ocr.mjs','apps/background-agent/local-ocr.ps1',
  'apps/background-agent/practice.mjs','apps/background-agent/practice.html','apps/background-agent/parallel.html','apps/background-agent/practice.ollama.mjs',
  ...['agent-gateway.mjs','web-tab.mjs','maa-driver.mjs','maa-runtime.mjs','maa.ps1','maa-worker.cs',
    'windows-native.cs','browser-window.cs','window-frames.cs','uia-actions.cs','uia-tables.cs','native-items.cs','code-editor.cs','office.cs','licenses/LGPL-3.0-only.txt',
    ...['manifest.json','worker.js','page.js','popup.html','popup.css','popup.js','share.js','live.html','live.js'].map(x=>'browser/'+x),
  ].map(x=>'src/computer-use/'+x)];
export function standalonePackages(){
  const base=read('package.json');
  const dependencies=Object.fromEntries(['@modelcontextprotocol/sdk','sharp'].map(name=>[name,base.dependencies[name]]));
  const manifest={name:'quiet-use',version,type:'module',private:true,
    description:'Local MCP server for background browser and window control on Windows x64',
    license:'MIT',engines:{node:'>=24.2.0'},scripts:{
      start:'node apps/background-agent/main.mjs',guide:'node apps/background-agent/start.mjs',
      check:'node apps/background-agent/start.mjs --check',export:'node apps/background-agent/assemble.mjs',
      test:'node --test tests/background-agent.test.mjs tests/background-browser.test.mjs tests/background-start.test.mjs',
      build:'python scripts/build.py',
    },dependencies};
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
  for(const [asset,name] of Object.entries(rootFiles)){
    const file=standalone?name:join('apps/background-agent/distribution',asset);
    mkdirSync(dirname(join(dest,name)),{recursive:true});
    copyFileSync(join(project,file),join(dest,name),1);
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
  writeFileSync(join(dest,'show-forms.cmd'),showConfig('--config --forms-only','Web forms only. Inspect, fill blanks and click. Merge the JSON above into your MCP client.'),{flag:'wx'});
  writeFileSync(join(dest,'show-ocr.cmd'),showConfig('--config --local-ocr','Use local OCR. Check labels before acting.'),{flag:'wx'});
  writeFileSync(join(dest,'show-codex.cmd'),showConfig('--config-codex','Merge the TOML above into your Codex config.toml.'),{flag:'wx'});
  for(const [name,option] of [['start-demo.cmd',''],['start-parallel.cmd',' --parallel'],['practice-page.cmd',' --page-only'],['ollama-demo.cmd',' --ollama qwen3.5:4b']]){
    const launch=['@echo off','setlocal DisableDelayedExpansion','chcp 65001 >nul','set "NODE=node.exe"',
      'if exist "%~dp0runtime\\node.exe" set "NODE=%~dp0runtime\\node.exe"',
      '"%NODE%" "%~dp0apps\\background-agent\\practice.mjs"'+option,
      'set "CODE=%ERRORLEVEL%"','echo.','pause','exit /b %CODE%',''].join('\r\n');
    writeFileSync(join(dest,name),launch,{flag:'wx'});
  }
  const start=['@echo off','setlocal DisableDelayedExpansion','chcp 65001 >nul',
    'set "NODE=node.exe"','if exist "%~dp0runtime\\node.exe" set "NODE=%~dp0runtime\\node.exe"',
    'if not exist "%~dp0node_modules\\@modelcontextprotocol\\sdk\\package.json" goto missing',
    '"%NODE%" "%~dp0apps\\background-agent\\start.mjs" %*',
    'if not errorlevel 1 exit /b 0','goto failed',':missing',
    'echo 未找到依赖。请完整解压 win-x64 便携包。使用源码时，请先运行 npm ci --ignore-scripts。',
    'echo Extract the entire win-x64 zip. For source, run npm ci --ignore-scripts first.',
    ':failed','pause','exit /b 1',''].join('\r\n');
  writeFileSync(join(dest,'Start.cmd'),start,{flag:'wx'});
  for(const entry of ['SKILL.md','agents/openai.yaml','references/actions.md','references/text.md']){
    const path=join('skills','quiet-use',entry);
    mkdirSync(dirname(join(dest,path)),{recursive:true});
    copyFileSync(join(project,standalone?'':'apps/background-agent',path),join(dest,path),1);
  }
  return dest;
}
if(import.meta.main)console.log(assemble(process.argv[2]));
