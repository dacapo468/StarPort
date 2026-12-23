import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readdir, stat, rm } from 'node:fs/promises';
import { join, dirname, resolve, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { browseFolders, createFolder, directoryPath, sortByName, userFolders } from '../src/folders.mjs';
import { FileActions } from '../src/files.mjs';
import { ModelCatalog, antigravityModels, codexModels, parseAntigravityModels } from '../src/models.mjs';
import { createHub } from '../src/server.mjs';
import { claudeModels,claudeModelCatalog,claudeAliases } from '../src/claude-models.mjs';

test('Claude native names show resolved versions while preserving selectable aliases and custom deployments',()=>{
  const result=claudeModelCatalog([{value:'default',displayName:'Default',resolvedModel:'claude-sonnet-5'},
    {value:'sonnet',displayName:'Sonnet',resolvedModel:'claude-sonnet-5',supportsFastMode:false},
    {value:'opus',displayName:'Opus',resolvedModel:'claude-opus-5-5',supportsFastMode:true},
    {value:'claude-fable-5-2',displayName:'Fable 5.2',resolvedModel:'claude-fable-5-2',supportedEffortLevels:['low','medium','high','xhigh','max']},
    {value:'fable',displayName:'Fable 5.1',resolvedModel:'claude-fable-5-1',supportedEffortLevels:['low','medium','high','xhigh','max']},
    {value:'haiku',displayName:'Haiku',resolvedModel:'claude-haiku-4-5-20251001'},
    {value:'opus[1m]',displayName:'Opus (1M context)',resolvedModel:'claude-opus-5-5[1m]'},
    {value:'company',displayName:'Company model',resolvedModel:'custom-deployment'}]);
  assert.ok(result.models.every(m=>m.id!=='default'));
  assert.deepEqual(result.models.slice(0,6).map(m=>[m.id,m.label]),[['sonnet','Claude Sonnet 5'],['opus','Claude Opus 5.5'],['claude-fable-5-2','Claude Fable 5.2'],['fable','Claude Fable 5.1'],['haiku','Claude Haiku 4.5'],['opus[1m]','Claude Opus 5.5 · 1M']]);
  assert.equal(result.models[2].effort.defaultLevel,'high');
  assert.equal(result.models[0].supportsFastMode,false);
  assert.equal(result.models[1].supportsFastMode,true);
  assert.equal(Object.hasOwn(result.models[2],'supportsFastMode'),false);
  assert.equal(result.models[6].label,'Company model · custom-deployment');assert.equal(result.models.at(-1).id,'opusplan');assert.match(result.models.at(-1).label,/Opus 5\.5 → Claude Sonnet 5/);
  assert.equal(claudeModelCatalog([{value:'haiku',displayName:'Haiku'}]).models.length,1);
  assert.ok(claudeAliases().models.some(m=>m.id==='fable'&&m.label==='Claude Fable'));
});
test('Claude catalog initialization sends no prompt, retries a transient failure and closes on success, failure and timeout',async()=>{
  for(const mode of ['success','failure','timeout']){
    let closed=false,request;const result=await claudeModels({command:process.execPath,prefixArgs:[]},process.cwd(),input=>{
      request=input;assert.deepEqual(input.options.tools,[]);assert.equal(input.options.settings.disableAllHooks,true);assert.equal(input.options.persistSession,false);assert.equal(input.options.strictMcpConfig,true);
      return {supportedModels:async()=>{if(mode==='failure')throw new Error('offline');if(mode==='timeout')await new Promise(()=>{});return [{value:'opus',displayName:'Opus',resolvedModel:'claude-opus-5'}];},close:()=>{closed=true;}};
    },20);
    assert.equal(closed,true);assert.deepEqual(await request.prompt.next(),{done:true,value:undefined});
    assert.equal(result.source,mode==='success'?'native':'unavailable');
    if(mode!=='success')assert.ok(result.models.every(m=>!/5\.5/.test(m.label)));
  }
  let calls=0;
  const recovered=await claudeModels({command:process.execPath,prefixArgs:[]},process.cwd(),()=>{
    calls++;
    return {
      supportedModels:async()=>{
        if(calls===1)throw new Error('transient');
        return [{value:'claude-fable-5-2',displayName:'Fable 5.2',resolvedModel:'claude-fable-5-2',supportedEffortLevels:['low','medium','high','xhigh','max']}];
      },
      close(){}
    };
  },1000);
  assert.equal(calls,2);
  assert.equal(recovered.source,'native');
  assert.deepEqual(recovered.models.map(m=>[m.id,m.label]),[['claude-fable-5-2','Claude Fable 5.2']]);
});

test('folder browser handles Unicode/spaces, returns directories only, parent and empty folders',async()=>{
  const root=await mkdtemp(join(tmpdir(),'starport-folders-')),child=join(root,'论文 & notes');
  await mkdir(child);await mkdir(join(root,'.hidden'));await writeFile(join(root,'not-a-folder.txt'),'secret');
  const result=await browseFolders(root,root);
  assert.deepEqual(result.folders.map(f=>f.name),['.hidden','论文 & notes']);
  assert.equal(result.parent,dirname(root));assert.ok(result.roots.some(r=>r.path===root));
  assert.equal((await browseFolders(child,root)).folders.length,0);
  await assert.rejects(()=>directoryPath('relative'),/完整路径/);
  await assert.rejects(()=>directoryPath(join(root,'missing')),/不存在/);
  await assert.rejects(()=>directoryPath(join(root,'not-a-folder.txt')),/不存在/);
});
test('native catalogs preserve model ids, follow Codex pagination and ignore CLI chatter',async t=>{
  const models=await codexModels({command:process.execPath,prefixArgs:[resolve('tests/fixtures/models-rpc.mjs')]},process.cwd());
  assert.deepEqual(models.models.map(m=>m.id),['first','second']);
  assert.deepEqual(models.hiddenModels.map(m=>m.id),['hidden','hidden-with-effort']);
  assert.deepEqual(models.hiddenModels[1].effort.choices.map(c=>c.value),['high']);
  const tmp=await mkdtemp(join(tmpdir(),'starport-codex-retry-'));
  t.after(()=>rm(tmp,{recursive:true,force:true}));
  const marker=join(tmp,'attempt.txt'),rpcScript=join(tmp,'flaky-rpc.mjs');
  await writeFile(rpcScript,`import { existsSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const marker=${JSON.stringify(marker)};
const first=!existsSync(marker);
if(first)writeFileSync(marker,'1');
for await(const line of createInterface({input:process.stdin})){
  const r=JSON.parse(line);if(r.id==null)continue;
  if(r.method==='model/list'&&first){process.exit(1);}
  const result=r.method==='model/list'?{data:[{model:'recovered',displayName:'Recovered',supportedReasoningEfforts:[{reasoningEffort:'high',description:'High'}],defaultReasoningEffort:'high'}],nextCursor:null}:{};
  process.stdout.write(JSON.stringify({id:r.id,result})+'\\n');
}\n`);
  const waits=[];
  const retried=await codexModels({command:process.execPath,prefixArgs:[rpcScript]},process.cwd(),{wait:ms=>{
    waits.push(ms);
    if(ms===300)return delay(ms,undefined,{ref:false});
  }});
  assert.deepEqual(waits,[300,500,300]);
  assert.deepEqual(retried.models.map(m=>m.id),['recovered']);
  assert.deepEqual(parseAntigravityModels([
    'Fetching available models...',
    '\x1b[32mgemini-4-carbon-medium\tGemini 4 Carbon (Medium)\x1b[0m',
    'gemini-4-carbon-high\tGemini 4 Carbon (High)',
    'gemini-4-carbon-low\tGemini 4 Carbon (Low)',
    'Error: login needed'
  ].join('\n')),[
    {id:'gemini-4-carbon-medium',label:'Gemini 4 Carbon (Medium)'},
    {id:'gemini-4-carbon-high',label:'Gemini 4 Carbon (High)'},
    {id:'gemini-4-carbon-low',label:'Gemini 4 Carbon (Low)'}
  ]);
});
test('Codex retries a catalog with hidden models but no visible models',async()=>{
  const hidden={model:'hidden',hidden:true};
  for(const visible of [[{model:'visible'}],[]]){
    const pages=[[hidden],[hidden,...visible]];
    const catalog=await codexModels({},process.cwd(),{
      connect:async()=>({
        request:async()=>({data:pages.shift()}),
        closed:Promise.resolve(),
        close:async()=>{}
      }),
      wait:async()=>{}
    });
    assert.deepEqual(pages,[]);
    assert.deepEqual(catalog.models.map(m=>m.id),visible.map(m=>m.model));
    assert.deepEqual(catalog.hiddenModels.map(m=>m.id),['hidden']);
  }
});
test('Codex closes stdin before cleanup and preserves a fetched catalog when cleanup rejects',async()=>{
  const events=[];
  const serviceTiers=[{id:'priority',displayName:'Fast'},{id:'ultrafast',displayName:'Ultrafast'}];
  const catalog=await codexModels({},process.cwd(),{
    connect:async()=>{
      events.push('connect');
      return {
        request:async()=>({data:[{model:'visible',serviceTiers,defaultServiceTier:'priority'}]}),
        child:{stdin:{end:()=>events.push('stdin ended')}},
        closed:new Promise(()=>{}),
        close:async()=>{events.push('close');throw new Error('PROCESS_STOP_TIMEOUT');}
      };
    },
    wait:async ms=>{events.push(ms);}
  });
  assert.deepEqual(events,['connect','stdin ended',300,'close']);
  assert.equal(catalog.source,'native');
  assert.deepEqual(catalog.models.map(m=>m.id),['visible']);
  assert.deepEqual(catalog.models[0].serviceTiers,serviceTiers);
  assert.equal(catalog.models[0].defaultServiceTier,'priority');
});
test('Antigravity model catalog retries transient eligibility EOF and exposes CLI effort levels',async()=>{
  let attempts=0;const waits=[];
  const catalog=await antigravityModels({command:'agy.exe',prefixArgs:[]},process.cwd(),{
    wait:async ms=>{waits.push(ms);},
    run:async()=>{
      attempts++;
      if(attempts===1)throw Object.assign(new Error('Command failed'),{stderr:'Error: Eligibility check failed: failed to fetch user info: Get "https://www.googleapis.com/oauth2/v2/userinfo": EOF\n'});
      return {stdout:'gemini-4-carbon-high\tGemini 4 Carbon (High)\ngemini-4-argon-high\tGemini 4 Argon (High)\n',stderr:''};
    }
  });
  assert.equal(attempts,2);
  assert.deepEqual(waits,[800]);
  assert.deepEqual(catalog.models.map(m=>[m.id,m.label]),[
    ['gemini-4-carbon-high','Gemini 4 Carbon (High)'],
    ['gemini-4-argon-high','Gemini 4 Argon (High)']
  ]);
  assert.deepEqual(catalog.effort.choices.map(c=>[c.value,c.label]),[
    ['low','Low'],['medium','Medium'],['high','High'],['xhigh','Extra high'],['max','Max']
  ]);
  let denied=0;
  await assert.rejects(()=>antigravityModels({command:'agy.exe',prefixArgs:[]},process.cwd(),{
    wait:async()=>{},
    run:async()=>{denied++;throw Object.assign(new Error('denied'),{stderr:'Error: Eligibility check failed: 403 account not eligible'});}
  }),/denied/);
  assert.equal(denied,1);
});
test('catalog coalesces requests, separates workspaces and retries failures on refresh',async()=>{
  let calls=0,fail=false;
  const effort={source:'native',choices:[{value:'high',label:'High'}]};
  const catalog=new ModelCatalog('',async()=>{calls++;await new Promise(r=>setTimeout(r,10));if(fail)throw new Error('sensitive diagnostic');return {source:'native',models:[{id:'a',label:'A',effort},{id:'a',label:'duplicate',effort}]};});
  const [a,b]=await Promise.all([catalog.get('codex',{},'one'),catalog.get('codex',{},'one',true)]);
  assert.equal(calls,1);assert.deepEqual(a,b);assert.equal(a.models.length,1);
  await catalog.get('codex',{},'two');assert.equal(calls,2);
  fail=true;assert.deepEqual(await catalog.get('codex',{},'one',true),{models:[],source:'unavailable'});
  assert.deepEqual(catalog.knownCatalog('codex',{})?.models.map(m=>m.id),['a']);
  fail=false;assert.equal((await catalog.get('codex',{},'one',true)).models.length,1);
});
test('a hidden-only catalog keeps model capabilities during a degraded refresh',async()=>{
  const runtime={};
  const hiddenModels=[{id:'hidden',label:'Hidden',effort:{source:'native',choices:[{value:'high',label:'High'}]}}];
  let result={source:'native',models:[],hiddenModels};
  const catalog=new ModelCatalog('',async()=>result);
  assert.deepEqual(await catalog.get('codex',runtime,'here'),{source:'unavailable',models:[],hiddenModels});
  result={source:'native',models:[]};
  assert.deepEqual(await catalog.get('codex',runtime,'here',true),{source:'unavailable',models:[]});
  assert.deepEqual(catalog.knownCatalog('codex',runtime),{source:'known',models:hiddenModels});
});
test('folder and model APIs require authentication and reject cross-site/invalid paths',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'starport-choices-'));let received;
  const registry={models:async(...args)=>{received=args;return {source:'native',models:[{id:'selected',label:'Selected'}]};}};
  const hub=createHub({port:0,dataDir:dir,registry});const port=await hub.listen();t.after(()=>hub.close());
  const base='http://127.0.0.1:'+port,headers={'X-Hub-Token':hub.token};
  for(const path of ['/api/folders','/api/providers/codex/models']){
    assert.equal((await fetch(base+path)).status,401);
    assert.equal((await fetch(base+path,{headers:{...headers,Origin:'https://example.com'}})).status,403);
  }
  const folder=await(await fetch(base+'/api/folders?'+new URLSearchParams({path:dir}),{headers})).json();assert.equal(folder.path,dir);
  const models=await(await fetch(base+'/api/providers/codex/models?'+new URLSearchParams({workspace:dir,refresh:'1'}),{headers})).json();assert.equal(models.models[0].id,'selected');assert.deepEqual(received,['codex',dir,true]);
  assert.equal((await fetch(base+'/api/providers/codex/models?workspace=relative',{headers})).status,400);
});

// context-menu-folders-20261004: quick-access places, new folders and opening folders in Explorer.
test('folder browser lists existing quick-access places first and marks drives',async()=>{
  const root=await mkdtemp(join(tmpdir(),'starport-places-')),desktop=join(root,'桌面 Desktop');await mkdir(desktop);
  const result=await browseFolders(root,root,async()=>[{label:'桌面',path:desktop},{label:'下载',path:join(root,'missing')}]);
  assert.deepEqual(result.roots.filter(r=>r.kind==='place').map(r=>r.label),['桌面','主目录','默认工作目录']);
  assert.equal(result.roots[0].path,desktop);
  assert.ok(result.roots.some(r=>r.kind==='drive'));
  assert.ok(result.roots.every(r=>['place','drive'].includes(r.kind)));
});
test('user folders resolve to absolute paths, falling back to the home folder',async()=>{
  const places=await userFolders();
  assert.deepEqual(places.map(p=>p.label),['桌面','文档','下载']);
  assert.ok(places.every(p=>isAbsolute(p.path)));
});
test('new folders accept Unicode names and reject unsafe, reserved or duplicate names',async()=>{
  const root=await mkdtemp(join(tmpdir(),'starport-create-'));
  const created=await createFolder(root,'  论文 & notes (2) ');
  assert.deepEqual(created,{name:'论文 & notes (2)',path:join(root,'论文 & notes (2)')});
  assert.ok((await stat(created.path)).isDirectory());
  await assert.rejects(()=>createFolder(root,'论文 & notes (2)'),error=>error.status===409&&/已存在/.test(error.message));
  for(const name of ['','   ','a/b','a\\b','..','.','trailing.','CON','nul.txt','com1','a:b','a*b','a?b','a"b','a<b','a|b','x'.repeat(256),42,null])
    await assert.rejects(()=>createFolder(root,name),/文件夹名称无效/,String(name));
  await assert.rejects(()=>createFolder(join(root,'missing'),'child'),/不存在/);
  await assert.rejects(()=>createFolder('relative','child'),/完整路径/);
  assert.deepEqual(await readdir(root),['论文 & notes (2)']);
});
test('folder creation and opening are authenticated and only reach Explorer for real folders',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'starport-folder-api-')),opened=[];
  const fileActions=new FileActions({launch:async(action,path)=>{opened.push([action,path]);return {ok:true,canceled:false};}});
  const hub=createHub({port:0,dataDir:join(dir,'data'),registry:{models:async()=>({models:[]})},fileActions});const port=await hub.listen();t.after(()=>hub.close());
  const base='http://127.0.0.1:'+port,headers={'X-Hub-Token':hub.token,'Content-Type':'application/json'};
  const post=(path,data,extra={})=>fetch(base+path,{method:'POST',headers:{...headers,...extra},body:JSON.stringify(data)});
  for(const path of ['/api/folders','/api/folders/open']){
    assert.equal((await fetch(base+path,{method:'POST',body:'{}'})).status,401);
    assert.equal((await post(path,{parent:dir,name:'x',path:dir},{Origin:'https://example.com'})).status,403);
  }
  const response=await post('/api/folders',{parent:dir,name:'新项目'});assert.equal(response.status,201);
  const created=await response.json();assert.equal(created.path,join(dir,'新项目'));
  assert.equal((await post('/api/folders',{parent:dir,name:'新项目'})).status,409);
  assert.equal((await post('/api/folders',{parent:dir,name:'bad/name'})).status,400);
  assert.equal((await post('/api/folders/open',{path:created.path})).status,200);
  assert.deepEqual(opened,[['open-folder',created.path]]);
  for(const path of [join(dir,'missing'),'relative',join(dir,'data','hub.sqlite')])assert.equal((await post('/api/folders/open',{path})).status,400);
  assert.equal(opened.length,1);
});

test('folder names sort English first, then Chinese by pinyin, whatever the system language',async t=>{
  const sorted=names=>sortByName([...names].reverse().map(name=>({name}))).map(item=>item.name);
  const expected=['_tmp','2月','10月','Apple','apple2','file2','file10','file中','zebra','格式工厂','火绒','夸克下载',
    '论文2','论文10','论文a','论文终稿','奇游加速器','微信开发者工具','游戏开发','植物大战僵尸'];
  assert.deepEqual(sorted(expected),expected);
  const root=await mkdtemp(join(tmpdir(),'starport-name-order-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  for(const name of ['火绒','Zoo','格式工厂','夸克下载'])await mkdir(join(root,name));
  for(const name of ['游戏.txt','植物.txt','b.txt','微信.txt'])await writeFile(join(root,name),'');
  const result=await browseFolders(root,root,async()=>[]);
  assert.deepEqual(result.folders.map(item=>item.name),['Zoo','格式工厂','火绒','夸克下载']);
  assert.deepEqual(result.files.map(item=>item.name),['b.txt','微信.txt','游戏.txt','植物.txt']);
});
