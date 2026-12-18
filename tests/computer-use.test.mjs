import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readdir,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import sharp from 'sharp';
import {mergeActivity,blockText} from '../src/activity.mjs';
import {parseCodexActivity} from '../src/adapters/codex-events.mjs';
import {convertTurns} from '../src/history.mjs';
import {createComputerGateway} from '../src/computer-use/gateway.mjs';
import {openTurnMcp,TurnMcp} from '../src/turn-mcp.mjs';
import {driverFiles,windowsDriver} from '../src/computer-use/driver.mjs';
import {createHub} from '../src/server.mjs';
import {runAcp} from '../src/adapters/acp.mjs';
import {antigravityModels} from '../src/models.mjs';
import {computerModelId} from '../src/computer-use/capabilities.mjs';

test('reserved MCP results redact on live, merge, and history paths without a plugin instance',()=>{
  const raw={type:'mcpToolCall',id:'item-1',server:'starport_redacted_fixture_1234',tool:'inspect',
    status:'completed',durationMs:11,arguments:{secret:'PRIVATE_BODY'},
    result:{content:[{type:'text',text:'PRIVATE_TREE'},{type:'image',data:'PRIVATE_BASE64'}],
      structuredContent:{summary:{width:640,height:480,characters:'PRIVATE_TEXT',errorCode:'PRIVATE_ERROR',note:'PRIVATE_NOTE'}}}};
  const events=parseCodexActivity('item/completed',{item:raw});
  const rows=[];
  mergeActivity(rows,events[0]);
  mergeActivity(rows,{type:'activity',item:{id:raw.id,output:'PRIVATE_RAW'},delta:'PRIVATE_DELTA'});
  const missingServer={...raw,id:'item-2',server:undefined,status:'failed',error:{message:'PRIVATE_DRIVER_ERROR'}};
  const history=convertTurns([{id:'turn-1',status:'completed',items:[raw,missingServer]}],new Date(0).toISOString());
  for(const output of [events,rows,history,parseCodexActivity('item/completed',{item:missingServer})])
    assert.doesNotMatch(JSON.stringify(output),/PRIVATE_/);
  assert.equal(rows[0].name,'inspect');
  assert.equal(rows[0].durationMs,11);
  assert.deepEqual(rows[0].summary,{width:640,height:480});
  assert.equal(blockText([{type:'inputText',text:'hello'},{type:'inputImage',imageUrl:'PRIVATE_BASE64'}]),'hello\n[image]');
});

test('an MCP error without server metadata cannot leak to any SSE frame, SQLite message, or backup',{timeout:8000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'starport-mcp-logs-'));
  const registry={probe:async()=>({installed:true,loggedIn:true}),models:async()=>({models:[]}),
    resolve:()=>({command:process.execPath,prefixArgs:[]}),record(){}};
  const hub=createHub({port:0,dataDir:root,registry,implementations:{codex:async({emit})=>{
    const item={id:'lost-server-item',type:'mcpToolCall',tool:'fixture',status:'failed',
      error:{message:'CuaPrivateCanary_error'},arguments:{text:'CuaPrivateCanary_arguments'},
      result:{content:[{type:'image',data:'CuaPrivateCanary_base64'},{type:'text',text:'CuaPrivateCanary_tree'}]}};
    for(const event of parseCodexActivity('item/completed',{item}))emit(event);
    emit({type:'replace',text:'trace fixture complete'});
  }}});
  const stream=new AbortController();
  t.after(async()=>{stream.abort();await hub.close();await rm(root,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+await hub.listen();
  const headers={'X-Hub-Token':hub.token,Origin:base,'Content-Type':'application/json'};
  const response=await fetch(base+'/api/events',{headers,signal:stream.signal});
  assert.equal(response.status,200);
  const observed=(async()=>{
    let output='';
    const decode=new TextDecoder();
    for await(const bytes of response.body){
      output+=decode.decode(bytes,{stream:true});
      if(output.includes('trace fixture complete')&&output.includes('lost-server-item'))return output;
    }
    return output;
  })();
  const chat=hub.store.newChat({provider:'codex',workspace:root,options:{codex:{model:'fixture-model'}}});
  await hub.runner.start(chat.id,'test redaction');
  await hub.runner.active.get(chat.id)?.done;
  const emitted=await observed;
  const backup=await (await fetch(base+'/api/export',{headers})).text();
  const rows=hub.store.db.prepare('SELECT content,details FROM messages WHERE chat_id=?').all(chat.id);
  for(const medium of [emitted,backup,JSON.stringify(rows)]){
    assert.match(medium,/lost-server-item/);
    assert.doesNotMatch(medium,/CuaPrivateCanary/);
  }
});

const baseline={hwnd:100,pid:8,created:'1000',klass:'Notepad',name:'notepad',title:'a.txt',documentId:'sample-tab',enabled:true,owned:false,x:10,y:10,w:500,h:400};
const fixture=()=>{
  let window={...baseline},document='',stops=0;
  const calls=[],tree=[
    {role:'Document',label:'文本编辑器',enabled:true,element_token:'document',element_index:0,
      frame:{x:10,y:10,w:500,h:400},screenshot_frame:{x:0,y:0,w:500,h:400}},
    {role:'TitleBar',label:'Title',enabled:true,element_token:'title',element_index:1},
    {role:'Edit',label:'Password',enabled:true,element_token:'password',is_password:true},
  ];
  const driver={
    async native(method,args){
      if(method==='list')return [{...window}];
      if(method==='identify_controls')return args.selectors.map(()=> 'control-runtime-id');
      if(method==='read_control')return document;
      return {...window};
    },
    async call(name,args,_identity,guard,verify){
      await verify();guard();calls.push({name,args});
      if(name==='type_text')document=args.text;
      if(name==='set_value')document=args.value;
      if(name==='get_window_state')return {structuredContent:{pid:window.pid,window_id:window.hwnd,coordinate_frame:'window',
        screenshot_composited:true,elements:tree},content:[{type:'image',mimeType:'image/png',data:'unused'}]};
      return {structuredContent:{effect:'confirmed',delivery:{mode:'background'}}};
    },
    async stop(){stops++;},async dispose(){},
  };
  const gateway=createComputerGateway({driver,changed(){}});
  return {gateway,calls,tree,driver,setWindow:patch=>Object.assign(window,patch),get document(){return document;},get stops(){return stops;}};
};

async function grant(gateway){
  const [choice]=await gateway.list('chat');
  await gateway.authorize('chat',choice.selectionToken,gateway.publicState().version);
  const controller=new AbortController();
  const turn=gateway.prepare({chatId:'chat',authorization:gateway.freeze({chatId:'chat'}),runId:'turn',signal:controller.signal,stop(){}});
  const call=(name,args={})=>turn.call(name,args,controller.signal);
  return {turn,call,controller};
}

test('gateway binds the window, drops composited images, and refuses unsafe or nonempty writes',async()=>{
  const f=fixture(),{call}=await grant(f.gateway);
  const inspect=await call('computer_inspect');
  assert.equal(inspect.content.length,1);
  assert.match(inspect.content[0].text,/截图包含合成桌面/);
  const packet=JSON.parse(inspect.content[0].text.split('\n')[1]);
  assert.equal(packet.controls.some(control=>control.role==='TitleBar'),false);
  assert.equal((await call('computer_click',{x:999,y:999,snapshot:packet.snapshot})).isError,true);
  const token=packet.controls[0].token;
  const password=packet.controls[1].token;
  assert.equal((await call('computer_write_text',{token:password,text:'x'})).isError,true);
  assert.equal((await call('computer_write_text',{token,text:'x',pid:8})).isError,true);
  const written=await call('computer_write_text',{token,text:'一\n\n二'});
  assert.equal(written.isError,undefined);
  assert.equal(f.document,'一\r\r二');
  const next=JSON.parse((await call('computer_inspect')).content[0].text.split('\n')[1]);
  assert.equal((await call('computer_write_text',{token:next.controls[0].token,text:'overwrite'})).structuredContent.summary.errorCode,'nonempty_document');
  assert.equal((await call('computer_click',{token})).isError,true);
  f.setWindow({owned:true});
  assert.match((await call('computer_inspect')).content[0].text,/owned_window/);
  assert.equal(f.gateway.publicState().authorization,null);
  await f.gateway.dispose();
});

test('mismatched snapshots and replaced or foreign controls never dispatch a mutation',async()=>{
  for(const fault of ['pid','hwnd','foreign','replacement','filled']){
    const f=fixture(),{call}=await grant(f.gateway);
    let dispatched=0;
    const packet=JSON.parse((await call('computer_inspect')).content[0].text.split('\n')[1]);
    const original=f.driver.call;
    f.driver.call=async(name,...args)=>{
      if(name==='type_text'){
        await args[3]();
        dispatched++;
        return {structuredContent:{effect:'confirmed',delivery:{mode:'background'}}};
      }
      const result=await original(name,...args);
      if(fault==='pid')result.structuredContent.pid++;
      if(fault==='hwnd')result.structuredContent.window_id++;
      if(fault==='foreign')result.structuredContent.elements=[{...f.tree[0],window_id:1234,element_token:'foreign'}];
      return result;
    };
    const native=f.driver.native;
    f.driver.native=async(name,args)=>{
      if(name==='read_control'&&fault==='replacement')throw Error('UIA runtime id changed');
      if(name==='read_control'&&fault==='filled')return 'new user input';
      return native(name,args);
    };
    assert.equal((await call('computer_write_text',{token:packet.controls[0].token,text:'test'})).isError,true);
    assert.equal(dispatched,0);
    await f.gateway.dispose();
  }
});

test('an eligible send freezes the same authorization through deferred MCP open',async()=>{
  const f=fixture(),registry=new TurnMcp();
  registry.add('computer-use',f.gateway.prepare,f.gateway.freeze);
  const context={chatId:'chat',signal:new AbortController().signal};
  const before=registry.capture(context);
  const [old]=await f.gateway.list('chat');
  await f.gateway.authorize('chat',old.selectionToken,f.gateway.publicState().version);
  const first=registry.capture(context);
  f.setWindow({hwnd:101,title:'second'});
  const [second]=await f.gateway.list('chat');
  await f.gateway.authorize('chat',second.selectionToken,f.gateway.publicState().version);
  assert.equal(await registry.open(context,before),null);
  assert.equal(await registry.open(context,first),null);
  assert.equal(f.calls.length,0);
  const current=await registry.open(context,registry.capture(context));
  assert.ok(current);
  current.close();
  await f.gateway.dispose();
});

test('Runner ends a visible grant that expires during startup and runs a deliberately unmounted send',async t=>{
  const root=await mkdtemp(join(tmpdir(),'starport-computer-send-'));
  const registry={probe:async()=>({installed:true,loggedIn:true}),models:async()=>({models:[]}),
    resolve:()=>({command:process.execPath,prefixArgs:[]}),record(){}};
  let launches=0,preparations=0;
  const hub=createHub({port:0,dataDir:root,registry,implementations:{codex:async({emit,turnMcp})=>{
    assert.equal(turnMcp,undefined);
    launches++;
    emit({type:'replace',text:'ordinary chat'});
  }}});
  t.after(async()=>{await hub.close();await rm(root,{recursive:true,force:true});});
  const chat=hub.store.newChat({provider:'codex',workspace:root,options:{codex:{model:'fixture-model'}}});
  const authorizeVersion=4;
  hub.runner.turnMcp.add('computer-fixture',()=>{preparations++;return null;},context=>
    context.computerAuthorizationVersion===authorizeVersion?{version:authorizeVersion}:null);
  await assert.rejects(hub.runner.start(chat.id,'stale tab',[],{localDirect:true,computerAuthorizationVersion:3}),
    error=>error.code==='computer_authorization_changed');
  await hub.runner.start(chat.id,'was authorized',[],{localDirect:true,computerAuthorizationVersion:authorizeVersion});
  await hub.runner.active.get(chat.id)?.done;
  assert.equal(preparations,1);
  assert.equal(launches,0);
  const messages=()=>hub.store.db.prepare('SELECT content,details,status FROM messages WHERE chat_id=?').all(chat.id);
  assert.match(messages().find(row=>row.status==='error').details,/电脑操作授权已失效/);
  await hub.runner.start(chat.id,'no grant in this tab',[],{localDirect:true,computerAuthorizationVersion:null});
  await hub.runner.active.get(chat.id)?.done;
  assert.equal(preparations,1);
  assert.equal(launches,1);
  assert.ok(messages().some(row=>row.content==='ordinary chat'&&row.status==='complete'));
});

test('local HTTP sends mount only with the current grant version, and Goal starts with no tools',async t=>{
  const root=await mkdtemp(join(tmpdir(),'starport-computer-http-'));
  const registry={probe:async()=>({installed:true,nativeGoal:true}),resolve:()=>({command:process.execPath,prefixArgs:[]}),record(){}};
  const launched=[];
  const hub=createHub({dataDir:root,registry,port:0,implementations:{codex:async({turnMcp,options,emit})=>{
    launched.push({mounted:!!turnMcp,mode:options.mode});
    emit({type:'replace',text:'done'});
  }}});
  const f=fixture();
  t.after(async()=>{await hub.close();await f.gateway.dispose();await rm(root,{recursive:true,force:true});});
  hub.runner.turnMcp.add('computer-fixture',f.gateway.prepare,f.gateway.capture);
  const origin='http://127.0.0.1:'+await hub.listen();
  const chat=hub.store.newChat({provider:'codex',workspace:root,options:{codex:{model:'fixture-model'}}});
  const {binding}=await hub.runner.computerTarget(chat.id,{});
  const authorize=async()=>{const [choice]=await f.gateway.list(chat.id,binding);
    return (await f.gateway.authorize(chat.id,choice.selectionToken,f.gateway.publicState().version,binding)).authorization.version;};
  const stale=await authorize();
  f.setWindow({hwnd:101,title:'new window'});
  const current=await authorize();
  const send=async(payload)=>{
    const response=await fetch(origin+'/api/chats/'+chat.id+'/messages',{method:'POST',
      headers:{Origin:origin,'X-Hub-Token':hub.token,'Content-Type':'application/json'},body:JSON.stringify(payload)});
    const result=await response.json();
    await hub.runner.active.get(chat.id)?.done;
    return {status:response.status,error:result.error};
  };
  assert.equal((await send({text:'missing version'})).status,202);
  assert.equal((await send({text:'null version',computerAuthorizationVersion:null})).status,202);
  assert.equal((await send({text:'current version',computerAuthorizationVersion:current})).status,202);
  const staleResponse=await send({text:'stale version',computerAuthorizationVersion:stale});
  assert.equal(staleResponse.status,409);
  assert.match(staleResponse.error,/电脑操作授权已失效/);
  hub.store.updateChat(chat.id,{options:{codex:{model:'fixture-model',mode:'goal'}}});
  const goal=await hub.runner.computerTarget(chat.id,{});
  assert.equal(goal.supported,false);
  assert.match(goal.reason,/目标模式/);
  assert.equal((await send({text:'goal with a stale composer badge',computerAuthorizationVersion:current})).status,202);
  assert.equal((await send({text:'normal Goal send'})).status,202);
  assert.deepEqual(launched.map(row=>row.mounted),[false,false,true,false,false]);
  assert.deepEqual(launched.slice(-2).map(row=>row.mode),['goal','goal']);
});

test('the same partner can use a native model alias or change effort, but switching models requires a fresh grant',async t=>{
  const root=await mkdtemp(join(tmpdir(),'starport-computer-model-'));
  const model='claude-opus-4-8',effort={source:'native',choices:[{value:'low'},{value:'high'}]};
  const registry={probe:async()=>({installed:true,loggedIn:true,version:'2.1.337'}),resolve:()=>({command:process.execPath,prefixArgs:[]}),
    models:async()=>({models:[{id:'opus',resolvedModel:model,effort},{id:'sonnet',resolvedModel:'claude-sonnet-4-6',effort}]}),record(){}};
  const hub=createHub({dataDir:root,registry,port:0,implementations:{claude:async({turnMcp,emit})=>{
    assert.ok(turnMcp);
    emit({type:'replace',text:'mounted'});
  }}});
  const f=fixture();
  t.after(async()=>{await hub.close();await f.gateway.dispose();await rm(root,{recursive:true,force:true});});
  hub.runner.turnMcp.add('computer-fixture',f.gateway.prepare,f.gateway.capture);
  const chat=hub.store.newChat({provider:'claude',workspace:root,options:{claude:{model:'opus',effort:'low',permissionMode:'default'}}});
  const {binding,supported,reason}=await hub.runner.computerTarget(chat.id,{});
  assert.ok(supported,reason);
  assert.equal(binding.modelId,model);
  const [choice]=await f.gateway.list(chat.id,binding);
  const {authorization}=await f.gateway.authorize(chat.id,choice.selectionToken,f.gateway.publicState().version,binding);
  for(const selected of [{model,effort:'high'},{model:'sonnet',effort:'high'}]){
    hub.store.updateChat(chat.id,{options:{claude:{...selected,permissionMode:'default'}}});
    const target=await hub.runner.computerTarget(chat.id,{});
    assert.equal(!!f.gateway.freeze({chatId:chat.id,binding:target.binding}),selected.model===model);
    await hub.runner.start(chat.id,'fixture run',[],{localDirect:true,computerAuthorizationVersion:authorization.version});
    await hub.runner.active.get(chat.id)?.done;
    const answer=hub.store.messages(chat.id).at(-1);
    if(selected.model===model)assert.equal(answer.content,'mounted');
    else assert.match(answer.details.error,/模型.*变更/);
  }
});

test('agy print-catalog tiers share one window grant across both model ID forms',async t=>{
  const root=await mkdtemp(join(tmpdir(),'starport-computer-agy-tiers-'));
  const runtime={command:process.execPath,prefixArgs:[]};
  const catalog=await antigravityModels(runtime,root,{run:async()=>({stdout:[
    'gemini-4-neon-high\tGemini 4 Neon (High)',
    'gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)',
    'gemini-4-neon-medium\tGemini 4 Neon (Medium)',
    'gemini-4-neon-low\tGemini 4 Neon (Low)',
    'gemini-4-carbon-medium\tGemini 4 Carbon (Medium)',
    'gemini-4-carbon-high\tGemini 4 Carbon (High)',
    'gemini-4-neon-max\tGemini 4 Neon Max',
    'independent-high\tIndependent (High)',
  ].join('\n')})});
  for(const distinct of ['gemini-4-neon-max','independent-high'])
    assert.equal(computerModelId('antigravity',distinct,catalog),distinct);
  const registry={probe:async()=>({installed:true,loggedIn:true,nativeAcp:true,version:'1.6.0'}),
    resolve:()=>runtime,models:async()=>catalog,record(){}};
  const hub=createHub({dataDir:root,registry,port:0,implementations:{antigravity:async({turnMcp,authorizedModel,emit})=>{
    assert.ok(turnMcp);
    assert.equal(authorizedModel,'gemini-4-neon');
    emit({type:'replace',text:'mounted'});
  }}});
  const f=fixture();
  t.after(async()=>{await hub.close();await f.gateway.dispose();await rm(root,{recursive:true,force:true});});
  hub.runner.turnMcp.add('computer-fixture',f.gateway.prepare,f.gateway.capture);
  const defaults={mode:'auto',permissionMode:'configured',sandbox:true};
  const chat=hub.store.newChat({provider:'antigravity',workspace:root,
    options:{antigravity:{...defaults,model:'gemini-4-neon-xhigh'}}});
  const {binding}=await hub.runner.computerTarget(chat.id,{});
  assert.equal(binding.modelId,'gemini-4-neon');
  const [choice]=await f.gateway.list(chat.id,binding);
  const {authorization}=await f.gateway.authorize(chat.id,choice.selectionToken,f.gateway.publicState().version,binding);
  for(const selected of [
    {model:'gemini-4-neon',effort:'xhigh'},
    {model:'gemini-4-neon-high'},
    {model:'gemini-4-neon-xhigh'},
    {model:'gemini-4-carbon-high'},
  ]){
    const sameModel=selected.model!=='gemini-4-carbon-high';
    hub.store.updateChat(chat.id,{options:{antigravity:{...defaults,...selected}}});
    const target=await hub.runner.computerTarget(chat.id,{});
    assert.equal(!!f.gateway.freeze({chatId:chat.id,binding:target.binding}),sameModel);
    await hub.runner.start(chat.id,'fixture run',[],{localDirect:true,computerAuthorizationVersion:authorization.version});
    await hub.runner.active.get(chat.id)?.done;
    const answer=hub.store.messages(chat.id).at(-1);
    if(sameModel)assert.equal(answer.content,'mounted');
    else assert.match(answer.details.error,/模型.*变更/);
  }
});

test('window selection rejects forged, stale, cross-conversation and same-PID replacement identities',async t=>{
  t.mock.timers.enable({apis:['Date']});
  const f=fixture();
  const [choice]=await f.gateway.list('chat');
  await assert.rejects(f.gateway.authorize('other',choice.selectionToken,0),/selection_expired/);
  await assert.rejects(f.gateway.authorize('chat','100',0),/selection_expired/);
  const [expired]=await f.gateway.list('chat');
  t.mock.timers.tick(25001);
  await assert.rejects(f.gateway.authorize('chat',expired.selectionToken,0),/selection_expired/);
  const [sameProcess]=await f.gateway.list('chat');
  f.setWindow({hwnd:101});
  await assert.rejects(f.gateway.authorize('chat',sameProcess.selectionToken,0),/window_changed/);
  const [fresh]=await f.gateway.list('chat');
  await f.gateway.authorize('chat',fresh.selectionToken,0);
  await assert.rejects(f.gateway.authorize('chat',fresh.selectionToken,0),/version_conflict/);
  await f.gateway.dispose();
});

test('coordinate clicks use an unexpired unscaled client point and follow the selected document',async t=>{
  t.mock.timers.enable({apis:['Date']});
  const f=fixture(),{call}=await grant(f.gateway);
  const image=await sharp({create:{width:500,height:400,channels:3,background:'white'}}).png().toBuffer();
  const original=f.driver.call;
  f.driver.call=async(name,...args)=>{
    const output=await original(name,...args);
    if(name==='get_window_state'){
      Object.assign(output.structuredContent,{screenshot_composited:false,screenshot_width:500,screenshot_height:400,
        window_bounds:{x:9,y:9,width:502,height:402}});
      output.content[0].data=image.toString('base64');
    }
    return output;
  };
  const inspected=await call('computer_inspect');
  const {snapshot}=JSON.parse(inspected.content[0].text.split('\n')[1]);
  assert.equal(inspected.content[1].type,'image');
  assert.equal((await call('computer_click',{snapshot,x:501,y:23})).structuredContent.summary.errorCode,'invalid_coordinates');
  assert.equal((await call('computer_click',{snapshot,x:12,y:23})).isError,undefined);
  assert.deepEqual(f.calls.at(-1),{name:'click',args:{pid:8,window_id:100,x:12,y:23,delivery_mode:'background'}});
  const stale=JSON.parse((await call('computer_inspect')).content[0].text.split('\n')[1]).snapshot;
  t.mock.timers.tick(45001);
  assert.equal((await call('computer_click',{snapshot:stale,x:12,y:23})).structuredContent.summary.errorCode,'snapshot_expired');
  await call('computer_inspect');
  f.setWindow({documentId:'same-title-other-tab'});
  assert.equal((await call('computer_inspect')).structuredContent.summary.errorCode,'window_changed');
  assert.equal(f.gateway.publicState().authorization,null);
  await f.gateway.dispose();
});

test('replays window-local frame mappings from the real Win32 and Electron driver captures',async()=>{
  const captures=[
    {window_bounds:{x:47,y:40,width:516,height:363},screenshot_width:514,screenshot_height:361,
      frame:{x:78,y:176,w:290,h:45},screenshot_frame:{x:30,y:135,w:290,h:45},client:{x:48,y:71,w:514,h:332}},
    {window_bounds:{x:39,y:40,width:512,height:351},screenshot_width:510,screenshot_height:349,
      frame:{x:75,y:150,w:248,h:40},screenshot_frame:{x:35,y:109,w:248,h:40},client:{x:40,y:40,w:510,h:350}},
  ];
  for(const {window_bounds,screenshot_width,screenshot_height,frame,screenshot_frame,client} of captures){
    const f=fixture();
    f.setWindow(client);
    Object.assign(f.tree[0],{frame,screenshot_frame});
    const {call}=await grant(f.gateway);
    const picture=await sharp({create:{width:screenshot_width,height:screenshot_height,channels:3,background:'white'}}).png().toBuffer();
    const original=f.driver.call;
    f.driver.call=async(name,...args)=>{
      const response=await original(name,...args);
      if(name==='get_window_state'){
        Object.assign(response.structuredContent,{screenshot_composited:false,window_bounds,screenshot_width,screenshot_height});
        response.content[0].data=picture.toString('base64');
      }
      return response;
    };
    const {snapshot,note}=JSON.parse((await call('computer_inspect')).content[0].text.split('\n')[1]);
    assert.equal(note,undefined);
    assert.equal((await call('computer_click',{snapshot,x:95,y:80})).isError,undefined);
    assert.deepEqual(f.calls.at(-1).args,{x:95,y:80,pid:8,window_id:100,delivery_mode:'background'});
    await f.gateway.dispose();
  }
});

test('driver rejects modified executables, cleans owned runtime files, and refuses directory links',async t=>{
  const root=await mkdtemp(join(tmpdir(),'starport-driver-test-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const install=join(root,'driver-0.76.7'),outside=join(root,'unrelated'),runtime=join(root,'runtime');
  await mkdir(install);
  await writeFile(join(install,'cua-driver.exe'),'changed');
  await assert.rejects(driverFiles(root).verified(),/driver_integrity/);
  await mkdir(outside);
  await writeFile(join(outside,'sentinel'),'safe');
  await mkdir(runtime);
  await writeFile(join(runtime,'local'),'writable');
  await symlink(outside,join(runtime,'redirect'),process.platform==='win32'?'junction':'dir');
  await assert.rejects(driverFiles(root).clear(),/unsafe_path/);
  assert.equal(await readFile(join(runtime,'local'),'utf8'),'writable');
  assert.equal(await readFile(join(outside,'sentinel'),'utf8'),'safe');
  await rm(join(runtime,'redirect'));
  const abandoned=join(root,'download-ab123Z');
  await mkdir(abandoned);
  await writeFile(join(abandoned,'release.zip'),'discarded download');
  await driverFiles(root).clear();
  await assert.rejects(readdir(abandoned),{code:'ENOENT'});
  await assert.rejects(readFile(join(runtime,'local')), {code:'ENOENT'});
  assert.equal(await readFile(join(outside,'sentinel'),'utf8'),'safe');
});

test('invalid and cancelled driver downloads remove the staged files',{skip:process.platform!=='win32'||process.arch!=='x64'},async t=>{
  const root=await mkdtemp(join(tmpdir(),'starport-driver-download-test-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const files=driverFiles(root);
  const mock=t.mock.method(globalThis,'fetch',async()=>new Response('corrupt archive'));
  await assert.rejects(files.install(new AbortController().signal),/archive_integrity/);
  assert.deepEqual(await readdir(root),[]);
  const started=Promise.withResolvers(),cancel=new AbortController();
  mock.mock.mockImplementation(async(_url,{signal})=>new Response(new ReadableStream({
    start(stream){
      stream.enqueue(new Uint8Array([1,2,3]));
      signal.addEventListener('abort',()=>stream.error(signal.reason),{once:true});
      started.resolve();
    },
  })));
  const interrupted=files.install(cancel.signal);
  await started.promise;
  cancel.abort();
  await assert.rejects(interrupted,error=>error.name==='AbortError');
  assert.deepEqual(await readdir(root),[]);
});

test('emergency stop synchronously revokes authority and rejects queued requests',async()=>{
  const f=fixture();
  const {turn,call}=await grant(f.gateway);
  let transportClosed=false;
  turn.bindTransport(()=>{transportClosed=true;turn.close();});
  const started=Promise.withResolvers(),resume=Promise.withResolvers();
  f.driver.call=async(name,args,id,guard)=>{
    started.resolve();
    await resume.promise;
    guard();
  };
  f.driver.stop=async()=>{resume.resolve();};
  const running=call('computer_inspect');
  await started.promise;
  const queued=call('computer_inspect');
  const stop=f.gateway.revoke({stopConversation:true});
  assert.equal(f.gateway.publicState().authorization,null);
  assert.equal(transportClosed,true);
  for(const item of await Promise.all([running,queued,call('computer_inspect')]))assert.equal(item.structuredContent.summary.errorCode,'authorization_revoked');
  await stop;
  await f.gateway.dispose();
});

test('stopping while the driver package is being verified waits and prevents launch',async t=>{
  const stage=Promise.withResolvers(),entered=Promise.withResolvers();
  const driver=windowsDriver(process.cwd(),{async verified(){entered.resolve();return stage.promise;}});
  t.after(()=>driver.dispose());
  const work=driver.call('click',{},baseline,()=>{},async()=>baseline);
  const cancelled=assert.rejects(work,/driver_stopping/);
  await entered.promise;
  let done=false;
  const stopped=driver.stop().then(()=>{done=true;});
  await Promise.resolve();
  assert.equal(done,false);
  stage.resolve(process.execPath);
  await Promise.all([cancelled,stopped]);
  assert.equal(done,true);
});

test('a driver that exits after the forced stop deadline is restored on retry',async t=>{
  const root=await mkdtemp(join(tmpdir(),'starport-driver-recovery-test-'));
  const running=Promise.withResolvers(),tool=Promise.withResolvers(),exited=Promise.withResolvers();
  const restoring=Promise.withResolvers(),restored=Promise.withResolvers();
  const identity={...baseline,extendedStyle:0x80};
  const operations=[];
  const driver=windowsDriver(root,{verified:async()=>process.execPath},{openPipe(_command,args){
    if(args.includes('--direct'))return {
      child:{pid:42},exit:exited.promise,send(){},
      async request(message){
        if(message.method==='tools/call'){
          running.resolve();
          return tool.promise;
        }
      },
      close(){tool.reject(new Error('process_closed'));},
    };
    return {
      exit:Promise.resolve(),close(){},
      async request({command,identity}){
        operations.push(command);
        if(command==='restore'){
          restoring.resolve(identity);
          return restored.promise;
        }
      },
    };
  }});
  t.after(async()=>{exited.resolve();restored.resolve(true);await driver.dispose();await rm(root,{recursive:true,force:true});});
  const call=driver.call('type_text',{},identity,()=>{},async()=>identity);
  const cancelled=assert.rejects(call,/process_still_running/);
  await running.promise;
  await assert.rejects(driver.stop(),/process_still_running/);
  await cancelled;
  assert.deepEqual(operations,['attach','kill']);

  exited.resolve();
  let finished=false;
  const retried=driver.stop().then(()=>{finished=true;});
  assert.deepEqual(await restoring.promise,identity);
  assert.equal(finished,false);
  await assert.rejects(driver.call('click',{},identity,()=>{},async()=>identity),/driver_stopping/);
  restored.resolve(true);
  await retried;
  await driver.stop();
  assert.deepEqual(operations,['attach','kill','restore']);
});

test('turn MCP requires loopback bearer and rejects requests after abort',async()=>{
  const controller=new AbortController();
  const server=await openTurnMcp('test',{tools:[],call(){},close(){}},controller.signal);
  try{
    const request=(headers={},url=server.url,method='POST')=>fetch(url,{method,
      headers:{Accept:'application/json, text/event-stream','Content-Type':'application/json',...headers},
      ...(method==='POST'?{body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{
        protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'probe',version:'1'}}})}:{})});
    const authorization={Authorization:'Bearer '+server.env[server.envKey]};
    assert.equal((await request()).status,403);
    assert.equal((await request({...authorization,Origin:'http://127.0.0.1'})).status,403);
    assert.equal((await request(authorization,server.url+'?extra=true')).status,403);
    assert.equal((await request(authorization,server.url,'GET')).status,405);
    assert.equal((await request(authorization)).status,200);
    controller.abort();
    await assert.rejects(request(authorization));
  }finally{server.close();}
});

test('a native receipt is one use, exact-argument, cancellable and isolated from Codex approval semantics',async()=>{
  const f=fixture(),binding={provider:'claude',companionId:'claude-one',runtimeId:'local-v1'};
  const [choice]=await f.gateway.list('chat',binding);
  await assert.rejects(()=>f.gateway.authorize('chat',choice.selectionToken,f.gateway.publicState().version,{...binding,companionId:'claude-two'}),/selection_expired/);
  const [actual]=await f.gateway.list('chat',binding);
  await f.gateway.authorize('chat',actual.selectionToken,f.gateway.publicState().version,binding);
  assert.equal(f.gateway.freeze({chatId:'chat',binding:{...binding,runtimeId:'other-cli'}}),null);
  assert.equal(f.gateway.freeze({chatId:'chat',binding:{...binding,companionId:'claude-two'}}),null);
  const controller=new AbortController();
  const turn=f.gateway.prepare({chatId:'chat',binding,authorization:f.gateway.freeze({chatId:'chat',binding}),
    runId:'native-run',hostApproval:true,signal:controller.signal,stop(){}});
  const inspect=await turn.call('computer_inspect',{},controller.signal);
  const token=inspect.structuredContent.observation.controls[0].token;
  const args={token,text:'本次批准正文'};
  const write=input=>turn.call('computer_write_text',input,controller.signal);
  assert.equal((await write(args)).structuredContent.summary.errorCode,'approval_required');
  const denied=new AbortController();
  turn.approve('computer_write_text',args,denied.signal);
  denied.abort();
  assert.equal((await write(args)).structuredContent.summary.errorCode,'approval_required');
  turn.approve('computer_write_text',args);
  assert.equal((await write({...args,text:'一份不同的正文'})).structuredContent.summary.errorCode,'approval_required');
  assert.equal((await write({text:args.text,token})).isError,undefined);
  assert.equal((await write(args)).structuredContent.summary.errorCode,'approval_required');
  assert.equal(f.calls.filter(row=>row.name==='type_text').length,1);
  turn.approve('computer_write_text',args);
  await f.gateway.revoke();
  assert.equal((await write(args)).structuredContent.summary.errorCode,'authorization_revoked');
  assert.equal(f.calls.filter(row=>row.name==='type_text').length,1);
});

for(const waitForDriver of [false,true])test(
  waitForDriver?'CodeBuddy loses an unconfirmed model while a write waits at the driver boundary':
    'CodeBuddy drift to DeepSeek closes MCP immediately after approval',
  {timeout:14000},async t=>{
    const root=await mkdtemp(join(tmpdir(),'starport-computer-drift-'));
    const trigger=join(root,'send-model-update'),f=fixture(),controller=new AbortController();
    const binding={provider:'codebuddy',companionId:'hunyuan',runtimeId:'local',modelId:'hy4std'};
    const [choice]=await f.gateway.list('chat',binding);
    await f.gateway.authorize('chat',choice.selectionToken,f.gateway.publicState().version,binding);
    const spec=f.gateway.prepare({chatId:'chat',binding,authorization:f.gateway.freeze({chatId:'chat',binding}),
      runId:'native-run',hostApproval:true,signal:controller.signal});
    const text='PRIVATE_CANARY';
    const observation=(await spec.call('computer_inspect',{},controller.signal)).structuredContent.observation;
    const args={token:observation.controls[0].token,text};
    const endpoint=await openTurnMcp('computer-use',spec,controller.signal);
    const entered=Promise.withResolvers(),release=Promise.withResolvers();
    t.after(async()=>{release.resolve();controller.abort();endpoint.close();await f.gateway.dispose();await rm(root,{recursive:true,force:true});});
    const driverCall=f.driver.call;
    f.driver.call=async(name,input,identity,guard,verify)=>{
      if(name==='type_text'){await verify();entered.resolve();await release.promise;guard();}
      return driverCall(name,input,identity,guard,verify);
    };
    const headers={...Object.fromEntries(endpoint.http.headers.map(h=>[h.name,h.value])),Accept:'application/json, text/event-stream','Content-Type':'application/json'};
    const rpc=(method,params)=>fetch(endpoint.url,{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
    await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'fixture',version:'1'}});
    await rpc('tools/list',{});
    const requested=Promise.withResolvers();
    let control,approved=0;
    const run=runAcp({provider:'codebuddy',runtime:{command:process.execPath,
      prefixArgs:[fileURLToPath(new URL('./fixtures/computer-use-acp.mjs',import.meta.url))],
      env:{STARPORT_COMPUTER_ACP_CASE:waitForDriver?'drift-unknown':'drift-deepseek',
        STARPORT_COMPUTER_ACP_DRIFT_FILE:trigger,STARPORT_COMPUTER_ACP_ACTION_TOKEN:args.token}},
      options:{model:'hy4std',permissionMode:'default'},authorizedModel:'hy4std',session:'fixture-session',cwd:root,prompt:'synthetic',
      turnMcp:{...endpoint,approve(...parameters){const receipt=endpoint.approve(...parameters);if(receipt)approved++;return receipt;}},
      signal:controller.signal,emit:event=>{if(event.type==='approval')requested.resolve(event.request.id);},
      setControl:value=>control=value});
    const failed=assert.rejects(run,error=>error.code==='computer_authorization_changed'&&error.beforeLaunch===false&&
      /实际模型已变更或无法确认/.test(error.message));
    const approvalId=await Promise.race([requested.promise,run]);
    await control.answer(approvalId,{decision:'accept'});
    assert.equal(approved,1);
    let write;
    if(waitForDriver){
      write=rpc('tools/call',{name:'computer_write_text',arguments:args}).catch(()=>undefined);
      await Promise.race([entered.promise,run]);
    }
    await writeFile(trigger,'fixture update');
    await failed;
    assert.equal(f.gateway.publicState().authorization,null);
    assert.equal(endpoint.approve('computer_write_text',args),null);
    await assert.rejects(rpc('tools/call',{name:'computer_inspect',arguments:{}}));
    await assert.rejects(rpc('tools/call',{name:'computer_write_text',arguments:args}));
    release.resolve();
    if(write)assert.equal(await write,undefined);
    const after=await spec.call('computer_inspect',{},controller.signal);
    assert.equal(after.structuredContent.summary.errorCode,'authorization_revoked');
    assert.equal(f.document,'');
    assert.equal(f.calls.filter(row=>row.name==='type_text').length,0);
  });
