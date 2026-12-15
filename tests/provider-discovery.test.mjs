import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,unlinkSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {ACP_PROVIDER_IDS,PROVIDER_IDS} from '../src/provider-ids.mjs';
import {discover,ProviderRegistry,PROVIDERS} from '../src/providers.mjs';
import {Store} from '../src/storage.mjs';
import {dirname} from 'node:path';

test('managed ZCode follows the newest built release even after the old directory disappears', {skip:process.platform!=='win32'},t=>{
  const dir=mkdtempSync(join(tmpdir(),'sp-zcode-upgrade-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const pkg=version=>join(dir,'AI-CLI','ZCode-v'+version,'apps','zcode-cli','packages','cli');
  const shim=join(dir,'zcode.cmd');
  writeFileSync(shim,`"${process.execPath}" "${join(pkg('4.0.0'),'dist','zcode.cjs')}" %*\r\n`);
  for(const version of ['4.9.0','4.10.0','4.11.0']){
    const entry=join(pkg(version),'build','main.js');
    mkdirSync(dirname(entry),{recursive:true});
    writeFileSync(join(pkg(version),'package.json'),JSON.stringify({name:'@zcode/cli',bin:{zcode:'./build/main.js'}}));
    if(version!=='4.11.0')writeFileSync(entry,'fixture');
  }
  assert.deepEqual(discover(dir,'zcode',{command:shim}).prefixArgs,[join(pkg('4.10.0'),'build','main.js')]);
});

test('Claude can use the npm manifest when the Windows launcher format changes',{skip:process.platform!=='win32'},t=>{
  const dir=mkdtempSync(join(tmpdir(),'sp-claude-shim-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const pkg=join(dir,'node_modules','@anthropic-ai','claude-code'),shim=join(dir,'claude.cmd');
  mkdirSync(pkg,{recursive:true});
  writeFileSync(shim,'@echo off');
  writeFileSync(join(pkg,'package.json'),JSON.stringify({name:'@anthropic-ai/claude-code',bin:{claude:'cli.exe'}}));
  writeFileSync(join(pkg,'cli.exe'),'fixture');
  assert.deepEqual(discover(dir,'claude',{command:shim,prefixArgs:['--help']}),{command:join(pkg,'cli.exe'),prefixArgs:['--help']});
});

test('Antigravity discovery prefers a user install over its bundled fallback with stale PATH, while preserving explicit choices',()=>{
  const root=mkdtempSync(join(tmpdir(),'starport-agy-discovery-'));
  const local=join(root,'user'),user=join(local,'agy','bin','agy.exe'),bundled=join(root,'.runtime','antigravity','agy.exe'),pathDir=join(root,'path'),onPath=join(pathDir,process.platform==='win32'?'agy.exe':'agy');
  const previousPath=process.env.PATH,previousLocal=process.env.LOCALAPPDATA;
  try{
    for(const path of [join(local,'agy','bin'),join(root,'.runtime','antigravity'),pathDir])mkdirSync(path,{recursive:true});
    for(const path of [user,bundled,onPath])writeFileSync(path,'fixture only');
    process.env.PATH='';process.env.LOCALAPPDATA=local;
    assert.equal(discover(root,'antigravity').command,user);
    assert.equal(discover(root,'antigravity',{command:bundled,prefixArgs:['configured']}).command,bundled);
    assert.deepEqual(discover(root,'antigravity',{command:bundled,prefixArgs:['configured']}).prefixArgs,['configured']);
    process.env.PATH=pathDir;assert.equal(discover(root,'antigravity').command,onPath);
    process.env.PATH='';unlinkSync(user);assert.equal(discover(root,'antigravity').command,bundled);
  }finally{
    if(previousPath===undefined)delete process.env.PATH;else process.env.PATH=previousPath;
    if(previousLocal===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=previousLocal;
  }
});

test('Windows Codex prefers the registered desktop package over stale cached copies', {skip:process.platform!=='win32'}, ()=>{
  const root=mkdtempSync(join(tmpdir(),'starport-codex-discovery-'));
  const local=join(root,'local'),cached=join(local,'OpenAI','Codex','bin','cached');
  const standalone=join(root,'standalone'),packaged=join(root,'installed','app','resources');
  for(const dir of [cached,standalone,packaged]){
    mkdirSync(dir,{recursive:true});
    writeFileSync(join(dir,'codex.exe'),'fixture only');
  }
  const cacheExe=join(cached,'codex.exe'),installedExe=join(packaged,'codex.exe');
  const previousPath=process.env.PATH,previousLocal=process.env.LOCALAPPDATA;
  const discovery={packagedCodex:()=>installedExe};
  try{
    process.env.LOCALAPPDATA=local;
    process.env.PATH='';
    assert.equal(discover(root,'codex',{},discovery).command,installedExe);
    process.env.PATH=cached;
    assert.equal(discover(root,'codex',{},discovery).command,installedExe);
    assert.equal(discover(root,'codex',{}, {packagedCodex:()=>null}).command,cacheExe);
    assert.deepEqual(discover(root,'codex',{command:cacheExe,prefixArgs:['configured']},discovery),
      {command:cacheExe,prefixArgs:['configured']});
    process.env.PATH=standalone;
    assert.equal(discover(root,'codex',{},discovery).command,join(standalone,'codex.exe'));
  }finally{
    if(previousPath===undefined)delete process.env.PATH;else process.env.PATH=previousPath;
    if(previousLocal===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=previousLocal;
  }
});

test('a pinned Store Codex follows the registered package across upgrades and keeps its native session binding', {skip:process.platform!=='win32'}, t=>{
  const root=mkdtempSync(join(tmpdir(),'starport-codex-update-'));
  const store=new Store(':memory:');
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  function install(version){
    const resources=join(root,'WindowsApps',`OpenAI.Codex_${version}_x64__2p2nqsd0c76g0`,'app','resources');
    mkdirSync(resources,{recursive:true});
    const command=join(resources,'codex.exe');
    writeFileSync(command,'fixture');
    return command;
  }
  const previous=install('26.12.1.0'),prefixArgs=['--profile','work'];
  store.setSetting('providers',{codex:{command:previous,prefixArgs}});
  const registry=new ProviderRegistry(root,root,store);
  const config=()=>store.setting('providers').codex;
  assert.deepEqual(config(),{command:'codex-desktop',prefixArgs,sessionCommand:previous});
  let registered=previous;
  const lookup={packagedCodex:()=>registered,searchPath:''};
  assert.deepEqual(discover(root,'codex',config(),lookup),{command:previous,prefixArgs});
  registered=install('26.12.10.0');
  assert.deepEqual(discover(root,'codex',config(),lookup),{command:registered,prefixArgs});
  unlinkSync(previous);
  registry.configure('codex',{command:registered,prefixArgs});
  assert.equal(config().sessionCommand,previous);
  assert.deepEqual(discover(root,'codex',config(),lookup),{command:registered,prefixArgs});
  registered=null;
  assert.equal(discover(root,'codex',config(),lookup),null);
});

test('Qoder resolves the native installer and a Windows npm shim without a shell', {skip:process.platform!=='win32'}, t=>{
  const root=mkdtempSync(join(tmpdir(),'starport-qoder-discovery-'));
  const native=join(root,'qodercli.exe'), shim=join(root,'qoder.cmd');
  const packageDir=join(root,'node_modules','@qoder-ai','qodercli'), entry=join(packageDir,'cli.cjs');
  const oldBinary=process.env.QODER_CLI_BIN;
  t.after(()=>{if(oldBinary===undefined)delete process.env.QODER_CLI_BIN;else process.env.QODER_CLI_BIN=oldBinary;});
  writeFileSync(native,'fixture only');
  writeFileSync(shim,'@powershell -File qoder-dispatcher.ps1');
  process.env.QODER_CLI_BIN=native;
  assert.deepEqual(discover(root,'qoder'),{command:native,prefixArgs:[]});
  assert.deepEqual(discover(root,'qoder',{command:shim,prefixArgs:['fixed']}),{command:native,prefixArgs:['fixed']});
  mkdirSync(packageDir,{recursive:true});
  writeFileSync(join(packageDir,'package.json'),JSON.stringify({name:'@qoder-ai/qodercli',bin:{qodercli:'cli.cjs'}}));
  writeFileSync(entry,'// fixture');
  writeFileSync(shim,'@node cli.cjs');
  assert.deepEqual(discover(root,'qoder',{command:shim,prefixArgs:['fixed']}),{command:process.execPath,prefixArgs:[entry,'fixed']});
});

test('Qoder CLI CN follows Qoder in the provider catalogs',()=>{
  for(const ids of [ACP_PROVIDER_IDS,PROVIDER_IDS,Object.keys(PROVIDERS)]){
    assert.ok(ids.includes('qoder'));
    assert.equal(ids[ids.indexOf('qoder')+1],'qodercn');
  }
});

test('Qoder CLI CN detects its native install and override with an empty PATH',t=>{
  const root=mkdtempSync(join(tmpdir(),'starport-qodercn-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const windows=process.platform==='win32',homeKey=windows?'USERPROFILE':'HOME';
  for(const key of [homeKey,'QODERCN_CLI_BIN']){
    const before=process.env[key];
    t.after(()=>{if(before===undefined)delete process.env[key];else process.env[key]=before;});
  }
  process.env[homeKey]=root;
  delete process.env.QODERCN_CLI_BIN;
  const dir=join(root,'.qoder-cn','bin','qoderclicn');
  mkdirSync(dir,{recursive:true});
  const file=join(dir,windows?'qoderclicn.exe':'qoderclicn');
  const lookup=(override={},searchPath='')=>discover(root,'qodercn',override,{searchPath});
  writeFileSync(file,'fixture',{mode:0o755});
  assert.deepEqual(lookup(),{command:file,prefixArgs:[]});
  const custom=join(root,windows?'custom.exe':'custom');
  writeFileSync(custom,'fixture',{mode:0o755});
  process.env.QODERCN_CLI_BIN=custom;
  assert.deepEqual(lookup(),{command:custom,prefixArgs:[]});
  if(!windows)return;
  const unsupported=join(root,'custom.txt');
  writeFileSync(unsupported,'fixture');
  assert.equal(lookup({command:unsupported}),null);
  for(const name of ['qodercn.cmd','qoder-cn.cmd']){
    const shim=join(root,name);
    writeFileSync(shim,'@powershell -File qodercn-dispatcher.ps1');
    assert.deepEqual(lookup({command:shim,prefixArgs:['fixed']}),{command:custom,prefixArgs:['fixed']});
    writeFileSync(shim,'@echo unknown');
    assert.equal(lookup({command:shim}),null);
  }
  unlinkSync(file);
  delete process.env.QODERCN_CLI_BIN;
  const pkg=join(root,'node_modules','fixture'),entry=join(pkg,'cli.cjs');
  mkdirSync(pkg,{recursive:true});
  writeFileSync(entry,'// fixture');
  for(const name of ['qodercn.cmd','qoderclicn.cmd','qoder-cn.cmd']){
    const shim=join(root,name);
    writeFileSync(shim,'@node "%~dp0\\node_modules\\fixture\\cli.cjs" %*');
    assert.deepEqual(lookup({command:shim,prefixArgs:['fixed']}),{command:process.execPath,prefixArgs:[entry,'fixed']});
    assert.deepEqual(lookup({},root),{command:process.execPath,prefixArgs:[entry]});
    unlinkSync(shim);
  }
});

test('live provider verification reads the latest saved result without CLI discovery and excludes changed runtimes',()=>{
  const store=new Store(':memory:'),registry=new ProviderRegistry(process.cwd(),process.cwd(),store);
  store.setSetting('providers',{antigravity:{command:process.execPath,prefixArgs:[]}});
  registry.probe=()=>{throw Error('Live verification must not probe a CLI');};
  try{
    registry.record('antigravity',false,'Old request failed');assert.equal(registry.verifications().antigravity.ok,false);
    registry.record('antigravity',true);assert.equal(registry.verifications().antigravity.ok,true);assert.equal(registry.verifications().antigravity.revision,2);
    registry.configure('antigravity',{command:process.execPath,prefixArgs:['changed']});assert.equal(registry.verifications().antigravity,undefined);
  }finally{store.close();}
});

test('a call that worked keeps the program check, a failed one checks again, and callers share one check',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'starport-provider-check-')),script=join(dir,'agy.mjs'),count=join(dir,'launches');
  writeFileSync(script,`import {appendFileSync} from 'node:fs';
    if (process.argv[2] === '--version') {
      appendFileSync(${JSON.stringify(count)},'x');
      console.log('agy 9.9.9');
    } else if (process.argv.slice(2).join(' ') === 'acp --help') {
      console.log('Agent Client Protocol stdio server');
    } else process.exitCode = 1;`);
  const launches=()=>{try{return readFileSync(count,'utf8').length;}catch{return 0;}};
  const store=new Store(':memory:'),registry=new ProviderRegistry(process.cwd(),dir,store);
  try{
    registry.configure('antigravity',{command:process.execPath,prefixArgs:[script]});
    // The page's list and a turn's start asking at once.
    const [first,second]=await Promise.all([registry.probe('antigravity'),registry.probe('antigravity')]);
    assert.equal(launches(),1);assert.equal(first,second);assert.equal(first.version,'agy 9.9.9');assert.equal(first.nativeAcp,true);
    registry.record('antigravity',true);
    const after=await registry.probe('antigravity');
    assert.equal(launches(),1);assert.equal(after.verification.ok,true);assert.equal(after.version,'agy 9.9.9');
    registry.record('antigravity',false,'Request failed');
    assert.equal((await registry.probe('antigravity')).verification.ok,false);assert.equal(launches(),2);
    await registry.probe('antigravity',true);assert.equal(launches(),3);
  }finally{store.close();}
});
