import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readdir,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import sharp from 'sharp';
import {createComputerGateway as createAgent} from '../src/computer-use/agent-gateway.mjs';
import {driverFiles,DRIVER_VERSION} from '../src/computer-use/maa-runtime.mjs';
import {windowsDriver} from '../src/computer-use/maa-driver.mjs';

const createComputerGateway=options=>createAgent({...options,sharp});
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
      return {...window};
    },
    async call(name,args,_identity,guard,verify){
      await verify();guard();calls.push({name,args});
      if(name==='type_text')document=args.text;
      if(name==='set_value')document=args.value;
      if(name==='get_window_state')return {readback:args.runtimeId?document:null,structuredContent:{pid:window.pid,window_id:window.hwnd,coordinate_frame:'window',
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
  const turn=gateway.prepare({chatId:'chat',authorization:gateway.freeze({chatId:'chat'}),runId:'turn',signal:controller.signal,requestApproval:async()=>true,stop(){}});
  const call=(name,args={})=>turn.call(name,args,controller.signal);
  return {turn,call,controller};
}

test('Windows Edit readback accepts CRLF conversion but verifies every other character',async t=>{
  for(const changed of [false,true]){
    const f=fixture();
    t.after(()=>f.gateway.dispose());
    f.setWindow({name:'editor',klass:'TestWindow'});
    Object.assign(f.tree[0],{role:'Edit',automation_id:'101',is_password:false,actions:['set_value']});
    const original=f.driver.call;
    f.driver.call=async(...args)=>{
      const result=await original(...args);
      if(result.readback)result.readback=result.readback.replaceAll('\n','\r\n')+(changed?' ':'');
      return result;
    };
    const {call}=await grant(f.gateway);
    const inspect=await call('computer_inspect');
    const {token}=JSON.parse(inspect.content[0].text.split('\n')[1]).controls[0];
    const text='第一行\n\n第二行';
    const written=await call('computer_write_text',{token,text});
    assert.equal(f.document,text);
    if(changed)assert.equal(written.structuredContent.summary.errorCode,'write_unverified');
    else assert.equal(written.structuredContent.summary.characters,text.length);
  }
});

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

test('controls-only authorization never requests a screenshot and still accepts control tokens',async()=>{
  const f=fixture(),binding={provider:'qwen',observation:'controls'};
  const [choice]=await f.gateway.list('chat',binding);
  await f.gateway.authorize('chat',choice.selectionToken,f.gateway.publicState().version,binding);
  const signal=new AbortController().signal;
  const turn=f.gateway.prepare({chatId:'chat',binding,authorization:f.gateway.freeze({chatId:'chat',binding}),
    runId:'turn',signal,requestApproval:async()=>true,stop(){}});
  const result=await turn.call('computer_inspect',{},signal);
  assert.equal(f.calls.find(call=>call.name==='get_window_state').args.include_screenshot,false);
  assert.equal(result.content.length,1);
  const snapshot=JSON.parse(result.content[0].text.split('\n')[1]);
  assert.equal(snapshot.snapshot,undefined);
  assert.equal((await turn.call('computer_click',{snapshot:'forged',x:20,y:20},signal)).isError,true);
  assert.equal((await turn.call('computer_write_text',{token:snapshot.controls[0].token,text:'fixture'},signal)).isError,undefined);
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
      if(fault==='replacement')throw Error('UIA runtime id changed');
      if(fault==='filled')result.readback='new user input';
      if(fault==='pid')result.structuredContent.pid++;
      if(fault==='hwnd')result.structuredContent.window_id++;
      if(fault==='foreign')result.structuredContent.elements=[{...f.tree[0],window_id:1234,element_token:'foreign'}];
      return result;
    };
    assert.equal((await call('computer_write_text',{token:packet.controls[0].token,text:'test'})).isError,true);
    assert.equal(dispatched,0);
    await f.gateway.dispose();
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

test('Maa rejects invalid, stale, blank or displaced coordinate gestures before input',async t=>{
  t.mock.timers.enable({apis:['Date']});
  const f=fixture(),{call}=await grant(f.gateway);
  t.after(()=>f.gateway.dispose());
  const empty=sharp({create:{width:500,height:400,channels:3,background:'black'}});
  const blank=(await empty.clone().png().toBuffer()).toString('base64');
  const box=await sharp({create:{width:48,height:48,channels:3,background:'white'}}).png().toBuffer();
  const visible=(await empty.composite([{input:box}]).png().toBuffer()).toString('base64');
  const original=f.driver.call;
  let picture=blank,moved=false;
  f.driver.call=async(name,...args)=>{
    const result=await original(name,...args);
    if(name==='get_window_state'){
      Object.assign(result.structuredContent,{client_only:true,screenshot_composited:false,
        screenshot_width:500,screenshot_height:400,window_bounds:{x:10,y:10,width:500,height:400}});
      result.content[0].data=picture;
      if(moved)f.setWindow({w:501});
    }
    return result;
  };
  const inspect=async()=>JSON.parse((await call('computer_inspect')).content[0].text.split('\n')[1]);
  const point={x:77,y:127,toX:77,toY:287};
  let view=await inspect();
  const drag=(patch={})=>call('computer_drag',{snapshot:view.snapshot,...point,...patch});
  const code=async action=>(await action).structuredContent.summary.errorCode;
  assert.equal(view.image,null);
  assert.equal(await code(drag()),'invalid_coordinates');
  picture=visible;
  view=await inspect();
  assert.equal(view.image.width,500);
  for(const patch of [{durationMs:99},{durationMs:1201},{durationMs:200.5},{x:0},{toY:400},{toX:500},{toY:127},{snapshot:'forged'}])
    assert.equal(await code(drag(patch)),'invalid_coordinates');
  for(const steps of [0,-11,1.5])assert.equal(await code(call('computer_scroll',{token:view.controls[0].token,steps})),'invalid_parameters');
  assert.equal(await code(call('computer_scroll',{token:view.controls[0].token,steps:1,snapshot:view.snapshot,x:4,y:5})),'invalid_coordinates');
  assert.equal(await code(call('computer_write_text',{token:view.controls[0].token,text:'a\0b'})),'invalid_write');
  f.setWindow({minimized:true});
  assert.equal(await code(drag()),'invalid_coordinates');
  assert.ok(f.calls.every(({name})=>name==='get_window_state'));
  view=await inspect();
  assert.equal((await drag()).isError,undefined);
  assert.deepEqual(f.calls.at(-1),{name:'drag',args:{pid:8,window_id:100,...point,width:500,height:400,durationMs:420,delivery_mode:'background'}});
  assert.equal(await code(drag()),'snapshot_expired');
  view=await inspect();
  t.mock.timers.tick(45001);
  assert.equal(await code(call('computer_scroll',{token:view.controls[0].token,steps:1})),'snapshot_expired');
  moved=true;
  assert.equal(await code(call('computer_inspect')),'window_changed');
  assert.equal(f.gateway.publicState().authorization,null);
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

test('Maa runtime rejects modified DLLs, cleans owned runtime files, and refuses directory links',async t=>{
  const root=await mkdtemp(join(tmpdir(),'starport-driver-test-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const install=join(root,'maa-'+DRIVER_VERSION),outside=join(root,'unrelated'),runtime=join(root,'maa-runtime');
  await mkdir(install);
  await writeFile(join(install,'MaaFramework.dll'),'changed');
  await assert.rejects(driverFiles(root,{custom:''}).verified(),/driver_integrity/);
  await mkdir(outside);
  await writeFile(join(outside,'sentinel'),'safe');
  await mkdir(runtime);
  await writeFile(join(runtime,'local'),'writable');
  await symlink(outside,join(runtime,'redirect'),process.platform==='win32'?'junction':'dir');
  await assert.rejects(driverFiles(root,{custom:''}).clear(),/unsafe_path/);
  assert.equal(await readFile(join(runtime,'local'),'utf8'),'writable');
  assert.equal(await readFile(join(outside,'sentinel'),'utf8'),'safe');
  await rm(join(runtime,'redirect'));
  const abandoned=join(root,'maa-download-ab123Z');
  await mkdir(abandoned);
  await writeFile(join(abandoned,'release.zip'),'discarded download');
  await driverFiles(root,{custom:''}).clear();
  await assert.rejects(readdir(abandoned),{code:'ENOENT'});
  await assert.rejects(readFile(join(runtime,'local')), {code:'ENOENT'});
  assert.equal(await readFile(join(outside,'sentinel'),'utf8'),'safe');
});

test('invalid and cancelled driver downloads remove the staged files',{skip:process.platform!=='win32'||process.arch!=='x64'},async t=>{
  const root=await mkdtemp(join(tmpdir(),'starport-driver-download-test-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const mock=t.mock.fn(async()=>new Response('corrupt archive'));
  const files=driverFiles(root,{custom:'',fetcher:mock});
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
    if(args.includes('-Worker'))return {
      child:{pid:42},exit:exited.promise,send(){},
      async request(message){
        if(message.command==='load')return 'v6.0.0';
        if(message.command==='execute'){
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
  assert.deepEqual(operations,['attach','arm','kill']);

  exited.resolve();
  let finished=false;
  const retried=driver.stop().then(()=>{finished=true;});
  assert.deepEqual(await restoring.promise,identity);
  assert.equal(finished,false);
  await assert.rejects(driver.call('click',{},identity,()=>{},async()=>identity),/driver_stopping/);
  restored.resolve(true);
  await retried;
  await driver.stop();
  assert.deepEqual(operations,['attach','arm','kill','restore']);
});
