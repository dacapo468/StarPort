import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,readFile} from 'node:fs/promises';
import {join,dirname,delimiter,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {existsSync} from 'node:fs';
import {deepseekDesktopRuntime,deepseekDesktopMetadata,isDeepseekDesktop} from '../src/deepseek-desktop.mjs';
import {discover} from '../src/providers.mjs';
import {deepseekBalance} from '../src/deepseek-usage.mjs';
import {loadModels} from '../src/models.mjs';
import {deepseekSelection} from '../src/adapters/deepseek.mjs';

async function installation(){
  const root=await mkdtemp(join(tmpdir(),'starport dsh 桌面-'));
  const launcher=join(root,'resources','runtime','cli','bin','dsh.cmd');
  await mkdir(dirname(launcher),{recursive:true});
  for(const file of [launcher,join(root,'DeepSeek Harness.exe'),join(root,'resources','app.asar')])await writeFile(file,'fixture');
  return {root,launcher};
}

test('desktop updates can move the CLI entry inside the official archive',async()=>{
  const {root,launcher}=await installation();
  await writeFile(launcher,String.raw`"%~dp0..\..\..\..\DeepSeek Harness.exe" --expose-internals "%~dp0..\..\..\app.asar\cli\new-entry.cjs" %*`);
  const runtime=deepseekDesktopRuntime(launcher);
  assert.equal(runtime.prefixArgs[1],join(root,'resources','app.asar','cli','new-entry.cjs'));
  assert.equal(isDeepseekDesktop(runtime),true);
});

test('official desktop launcher resolves to its Electron Node host, without a command shell',async()=>{
  const {root,launcher}=await installation(),runtime=deepseekDesktopRuntime(launcher);
  assert.equal(runtime.command,join(root,'DeepSeek Harness.exe'));
  assert.deepEqual(runtime.env,{ELECTRON_RUN_AS_NODE:'1'});
  assert.equal(runtime.prefixArgs[0],'--expose-internals');
  assert.equal(isDeepseekDesktop(runtime),true);
  const found=discover(root,'deepseek',{command:launcher,prefixArgs:['--patch','a & b.yml']});
  assert.deepEqual(found.prefixArgs,[...runtime.prefixArgs,'--patch','a & b.yml']);
  // The settings API displays resolved EXE/arguments. Saving those must retain
  // Electron's Node mode and must not duplicate the native entry point.
  assert.deepEqual(discover(root,'deepseek',{command:found.command,prefixArgs:found.prefixArgs}),found);
  assert.equal(deepseekDesktopRuntime(join(root,'dsh.cmd')),null);
  assert.equal(isDeepseekDesktop({command:runtime.command,prefixArgs:['some.js']}),false);
});

test('desktop CLI in PATH takes priority over the legacy embedded runtime', {skip:process.platform!=='win32'},async()=>{
  const {root,launcher}=await installation(),entry=join(root,'.runtime','deepseek','node_modules','@deepseek-ai','dsh','lib','bin.js');
  await mkdir(dirname(entry),{recursive:true});await writeFile(entry,'fixture');
  const previous=process.env.PATH;
  try{
    process.env.PATH='"'+dirname(launcher)+'"'+delimiter+join(root,'missing');
    assert.deepEqual(discover(root,'deepseek'),deepseekDesktopRuntime(launcher));
    process.env.PATH='';assert.deepEqual(discover(root,'deepseek'),{command:process.execPath,prefixArgs:[entry]});
  }finally{if(previous===undefined)delete process.env.PATH;else process.env.PATH=previous;}
});

test('Windows detects a new desktop without dsh on PATH, respecting explicit and PATH choices', {skip:process.platform!=='win32'},async t=>{
  const local=await mkdtemp(join(tmpdir(),'starport-dsh-local-'));
  const saved={LOCALAPPDATA:process.env.LOCALAPPDATA,ProgramFiles:process.env.ProgramFiles};
  t.after(async()=>{
    for(const [key,value] of Object.entries(saved))if(value===undefined)delete process.env[key];else process.env[key]=value;
    await rm(local,{recursive:true,force:true});
  });
  process.env.LOCALAPPDATA=local;
  process.env.ProgramFiles=join(local,'Program Files');
  const root=join(local,'Programs','DeepSeek Harness'),exe=join(root,'DeepSeek Harness.exe');
  const bin=join(root,'resources','runtime','cli','bin'),archive=join(root,'resources','app.asar');
  const check=(override={},searchPath='')=>discover(local,'deepseek',override,{searchPath});
  assert.equal(check(),null);
  await mkdir(bin,{recursive:true});
  await writeFile(exe,'fixture');
  await writeFile(join(bin,'dsh.cmd'),'fixture');
  assert.equal(check(),null);
  await writeFile(archive,'fixture');
  assert.deepEqual(check(),deepseekDesktopRuntime(exe));
  assert.equal(check({command:join(local,'removed.exe')}),null);
  const cli=join(local,'dsh.exe');
  await writeFile(cli,'fixture');
  assert.equal(check({},local).command,cli);
  assert.equal(check({command:cli}).command,cli);
  await rm(join(bin,'dsh.cmd'));
  assert.equal(check(),null);
});

test('desktop metadata uses the native ASAR runtime and preserves model/service reasoning identities',async()=>{
  const {launcher}=await installation(),runtime=deepseekDesktopRuntime(launcher);
  const result=await deepseekDesktopMetadata(runtime,'workspace & 项目',async(command,args,options)=>{
    assert.equal(command,runtime.command);assert.equal(args[0],'--expose-internals');
    assert.match(args[1],/deepseek-desktop-metadata\.cjs$/);assert.equal(args[2],runtime.prefixArgs[1]);
    assert.equal(options.env.ELECTRON_RUN_AS_NODE,'1');assert.equal(options.cwd,'workspace & 项目');assert.equal(options.windowsHide,true);
    return {stdout:JSON.stringify({source:'native',models:[
      {id:'flash',label:'Flash',provider:'deepseek-account',reasoning:{efforts:[{id:'off',name:'Off'},{id:'max',name:'Max'}],defaultEffort:'off'}},
      {id:'custom',label:'Custom',provider:'gateway'}]})};
  });
  assert.deepEqual(result.models[0].effort.choices.map(c=>c.value),['off','max']);
  assert.equal(result.models[0].effort.defaultLevel,'off');assert.equal(result.models[1].effort,null);
});

test('DSH 0.3 registers both native routes only after the shared authentication service is mounted',async t=>{
  const home=await mkdtemp(join(tmpdir(),'starport-dsh-auth-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  async function moduleFile(name,source){
    const dir=join(home,'node_modules',name==='js-yaml'?name:'@deepseek-ai/'+name);
    await mkdir(dir,{recursive:true});
    await writeFile(join(dir,'package.json'),JSON.stringify({type:'module',main:'index.js'}));
    await writeFile(join(dir,'index.js'),source);
  }
  await moduleFile('js-yaml','export const DEFAULT_SCHEMA={extend(){}}, Type=class {}, load=()=>[];');
  await moduleFile('dsh-app-boot','export function loadLayeredEnv(){}');
  await moduleFile('dsh-credentials-local',`
    export const resolveSpec=()=>({filename:'missing.yaml'}), renderFlatLayoutMigration=()=>null,
      parseCredentialsDocument=()=>({refs:new Map()});`);
  await moduleFile('dsh-http-proxy','export const installProxyFromEnvironment=()=>()=>{};');
  await moduleFile('cordis',`
    export class Context {
      provide(key,value){this[key]=value}
      plugin(p){
        if(p.inject?.some(key=>!this[key]))return;
        if(typeof p==='function')p(this);else p.apply(this);
      }
    }`);
  await moduleFile('dsh-llm',`
    export function LlmRuntime(ctx){
      const rows=[];
      ctx.llm={rows,listProviders:()=>rows,listModels:async()=>[{id:'shared'}],resolveModelInfo:async()=>null};
    }`);
  await moduleFile('dsh-deepseek-auth','export default ctx=>ctx.provide("deepseekAuth",{});');
  await moduleFile('dsh-authorization','export default ()=>{};');
  await moduleFile('dsh-deepseek-account','export default ()=>{};');
  for(const [suffix,id] of [['api-key','deepseek-official'],['account','deepseek-account']]){
    await moduleFile('dsh-llm-deepseek-'+suffix,`
      export const inject=['llm','deepseekAuth'];
      export function apply(ctx){ctx.llm.rows.push({id:'${id}'})}`);
  }
  const runtime={command:process.execPath,prefixArgs:[join(home,'cli.js')],env:{DSH_HOME:home}};
  await writeFile(runtime.prefixArgs[0],'');
  const {models}=await loadModels('deepseek',runtime,home);
  assert.deepEqual(models.map(m=>[m.provider,m.id]),[['deepseek-official','shared'],['deepseek-account','shared']]);
});

const installedDesktop=process.platform==='win32'&&process.env.LOCALAPPDATA
  ? deepseekDesktopRuntime(join(process.env.LOCALAPPDATA,'Programs','DeepSeek Harness','DeepSeek Harness.exe')) : null;

test('installed desktop discovers the same model separately through account and API channels',
  {skip:!installedDesktop,timeout:20000},async t=>{
    const home=await mkdtemp(join(tmpdir(),'starport-dsh-catalog-'));
    const listed=[];
    const server=createServer((req,res)=>{
      listed.push({path:req.url,account:req.headers['x-dsh-auth-token']});
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify({data:[
        {id:'deepseek-flash',name:'Account Flash',context_window:543210,api_capabilities:{anthropic_messages:{}}},
        {id:'deepseek-v4-pro',name:'Account Pro',api_capabilities:{anthropic_messages:{}}}
      ]}));
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(async()=>{
      server.closeAllConnections();
      await new Promise(resolve=>server.close(resolve));
      await rm(home,{recursive:true,force:true});
    });
    const origin='http://127.0.0.1:'+server.address().port;
    const runtime={...installedDesktop,env:{...installedDesktop.env,DSH_HOME:home,
      DSH_CATALOG_FIXTURE_KEY:'fixture-api-key',NO_PROXY:'127.0.0.1',no_proxy:'127.0.0.1'}};
    const sdk=join(home,'profiles','sdk');
    const credentials=join(home,'.credentials.yaml');
    const contents=JSON.stringify({version:1,records:{
      'deepseek-account-platform/default':{kind:'grant',payload:{version:1,token:'fixture-account-token',issuer:origin}}
    }});
    await mkdir(sdk,{recursive:true});
    await writeFile(credentials,contents);
    const patch=join(sdk,'cordis.patch.yml');
    const config=[
      {id:'agent-default-model',config:{provider:'unused',model:'invented-model'}},
      {id:'deepseek-account',config:{platformOrigin:origin,inferenceOrigin:origin,allowLoopbackHttp:true}},
      {id:'llm-deepseek-account',config:{baseURL:origin}},
      {id:'llm-deepseek',config:{baseURL:origin,apiKeyEnv:'DSH_CATALOG_FIXTURE_KEY',
        models:[{id:'deepseek-flash',name:'API Flash'}]}},
      {id:'llm-pi-ai',config:{providers:{'fixture-gateway':{baseURL:origin,api:'openai-completions',
        apiKeyEnv:'DSH_CATALOG_FIXTURE_KEY',models:[{id:'deepseek-flash',name:'Gateway Flash'}]}}}}
    ];
    await writeFile(patch,JSON.stringify(config));
    const {models}=await loadModels('deepseek',runtime,home);
    const identities=list=>list.map(({id,label,provider})=>({id,label,provider})).sort((a,b)=>a.provider.localeCompare(b.provider));
    assert.deepEqual(identities(models),[
      {id:'deepseek-flash',label:'Account Flash',provider:'deepseek-account'},
      {id:'deepseek-v4-pro',label:'Account Pro',provider:'deepseek-account'},
      {id:'deepseek-flash',label:'API Flash',provider:'deepseek-official'},
      {id:'deepseek-flash',label:'Gateway Flash',provider:'fixture-gateway'}
    ]);
    assert.deepEqual(listed,[{path:'/models',account:'fixture-account-token'}]);
    assert.ok(!JSON.stringify(models).includes('fixture-account-token'));
    assert.equal(await readFile(credentials,'utf8'),contents);

    const options={provider:'deepseek-account',model:'deepseek-flash'};
    const cached=models.find(row=>row.provider===options.provider&&row.id===options.model);
    const warm=await deepseekSelection(options,runtime,home,undefined,cached);
    assert.equal(warm.contextWindow,543210);
    assert.equal(listed.length,1,'cached capabilities do not query the account again');
    const cold=await deepseekDesktopMetadata(runtime,home,undefined,options);
    assert.deepEqual(identities(cold.models),[{id:options.model,label:'Account Flash',provider:options.provider}]);
    assert.equal(cold.models[0].contextWindow,warm.contextWindow);
    assert.equal(listed.length,2);

    await writeFile(patch,JSON.stringify([...config,{id:'llm-deepseek-account',disabled:true}]));
    const remaining=await loadModels('deepseek',runtime,home);
    assert.deepEqual(remaining.models.map(row=>row.provider).sort(),['deepseek-official','fixture-gateway']);
    assert.equal(listed.length,2);
  });

const installedCli=resolve('.runtime/deepseek/node_modules/@deepseek-ai/dsh/lib/bin.js');
test('installed standalone CLI reads its own catalog with no injected default model',
  {skip:!existsSync(installedCli),timeout:20000},async t=>{
    const home=await mkdtemp(join(tmpdir(),'starport-dsh-cli-catalog-'));
    t.after(()=>rm(home,{recursive:true,force:true}));
    await writeFile(join(home,'settings.yaml'),JSON.stringify({
      'agent-default-model':{provider:'unused',model:'invented-model'},
      'llm-deepseek':{models:[{id:'isolated-id',name:'Isolated Model'}]}
    }));
    const runtime={command:process.execPath,prefixArgs:[installedCli],env:{DSH_HOME:home}};
    const {models}=await loadModels('deepseek',runtime,home);
    assert.deepEqual(models.map(({id,label,provider})=>({id,label,provider})),[
      {id:'isolated-id',label:'Isolated Model',provider:'deepseek-official'}
    ]);
  });

test('desktop account quota cannot accidentally query the API balance endpoint',async()=>{
  const {launcher}=await installation(),runtime=deepseekDesktopRuntime(launcher);
  const result=await deepseekBalance(runtime,'unused','unused',{provider:'deepseek-account'},()=>{throw Error('Must not send account credentials to API balance');});
  assert.equal(result.status,'unsupported');assert.match(result.reason,/账号额度与 API 余额不同/);
});
