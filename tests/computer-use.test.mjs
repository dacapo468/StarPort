import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,readdir,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import sharp from 'sharp';
import {mergeActivity,blockText} from '../src/activity.mjs';
import {parseCodexActivity} from '../src/adapters/codex-events.mjs';
import {createAcpComputerHost} from '../src/adapters/custom-acp-computer.mjs';
import {parseClaudeEvent} from '../src/adapters/claude-events.mjs';
import {parseAntigravityEvent} from '../src/adapters/antigravity-events.mjs';
import {convertTurns} from '../src/history.mjs';
import {createComputerGateway} from '../src/computer-use/gateway.mjs';
import {openTurnMcp,TurnMcp} from '../src/turn-mcp.mjs';
import {driverFiles,DRIVER_VERSION} from '../src/computer-use/maa-runtime.mjs';
import {windowsDriver} from '../src/computer-use/maa-driver.mjs';
import {createHub} from '../src/server.mjs';
import {runAcp} from '../src/adapters/acp.mjs';
import {runCodex} from '../src/adapters/codex.mjs';
import {runZCode} from '../src/adapters/zcode.mjs';
import {runOllama} from '../src/adapters/ollama.mjs';
import {runDeepseek} from '../src/adapters/deepseek.mjs';
import {deepseekComputerOptions,probeDeepseekComputer} from '../src/adapters/deepseek-computer.mjs';
import {convertDeepseekEvents} from '../src/deepseek-history.mjs';
import {Runner} from '../src/runner.mjs';
import {antigravityModels} from '../src/models.mjs';
import {computerApproval,computerCapability,computerModelId,computerSupport} from '../src/computer-use/capabilities.mjs';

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
  const chat=hub.store.newChat({provider:'codex',workspace:root,options:{codex:{model:'fixture-model',permissionMode:'ask',sandbox:'workspace-write'}}});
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

const customFixture=fileURLToPath(new URL('./fixtures/custom-acp-computer.mjs',import.meta.url));
test('custom ACP translates approved background actions without sending the gateway references',async()=>{
  const dropdown={role:'ComboBox',options:[{optionIndex:0,label:'disabled',disabled:true},{optionIndex:1,label:'draft'}]};
  const slider={role:'Slider',range:{min:0,value:20,max:90,step:1}};
  const web={page:true},excel={officeView:{kind:'excel'}},editable={editModes:['empty','append','replace']};
  const cases=[
    [web,dropdown,['choose',1,1],['click',{optionIndex:1}]],
    [{},{...dropdown,actions:['choose']},['choose',1,1],['click',{optionIndex:1}]],
    [{},{...dropdown,actions:['choose']},['choose',1,0]],
    [{},{range:{min:0,max:90,step:.5,base:.25}},['range',1,3.75],['drag',{value:3.75}]],
    [{},{range:{min:0,max:90,step:.5,base:.25}},['range',1,3.5]],
    [{controlActionsOnly:true},{},['drag',1,2,3,4]],
    [web,{},['hover',1],['click',{gesture:'hover'}]],
    [web,{},['double',1],['click',{gesture:'double'}]],
    [{},{keys:['ArrowDown']},['key',1,'ArrowDown'],['press_key',{key:'ArrowDown'}]],
    [{},slider,['range',1,63],['drag',{value:63}]],
    [{gestures:['double']},{},['double',1],['click',{gesture:'double'}]],
    [{},{actions:['expand']},['expand',1],['click',{gesture:'expand'}]],
    [{},{actions:['expand']},['collapse',1]],
    [{editModes:['patch']},{editable:true},['patch',1,'a bc','bc','z'],
      ['write_text',{mode:'patch',expected:'a bc',match:'bc',text:'z'}]],
    [{via:true},{},['path',[[10,12],[62,13],[10,12]]],['drag',{x:10,y:12,toX:10,toY:12,via:[{x:62,y:13}]}]],
    [{via:true},{},['path',[[0,0],[21,999],[101,32]]]],
    [{},{},['path',[[0,0],[25,35],[62,22]]]],
    [{},{},['scrollX',1,-2],['scroll',{axis:'x',steps:-2}]],
    [excel,{},['cell','B3'],['click',{cell:'B3'}]],
    [excel,{},['cells','D3','B1'],['drag',{cell:'D3',toCell:'B1'}]],
    ...['append','replace'].map(mode=>[editable,{editable:true},[mode,1,'PRIVATE_OLD','PRIVATE_NEW'],
      ['write_text',{mode,expected:'PRIVATE_OLD',text:'PRIVATE_NEW'}]]),
    [web,dropdown,['choose',1,0]], [{},dropdown,['choose',1,1]],
    [{},slider,['range',1,90.5]], [{},slider,['range',1,2.5]],
    [{},{keys:['Home']},['key',1,'End']], [{},{},['hover',1]],
    [{},{editable:true},['append',1,'PRIVATE_OLD','PRIVATE_NEW']], [editable,{},['replace',1,'a','b']],
    [{},{},['scrollX',1,0]], [excel,{},['cells','A1','A1']], [{},{},['cell','A1']],
  ];
  for(const [extras,control,command,expected] of cases)for(const mode of ['image','controls']){
    const allowed=expected&&(command[0]!=='path'||mode==='image');
    const observation={...extras,controls:[{token:'PRIVATE_REF',...control}],snapshot:'PRIVATE_FRAME',layout:{width:720,height:480}};
    const calls=[],events=[],abort=new AbortController();
    const turnMcp={name:'computer-use',observation:mode,signal:abort.signal,async call(name,input){
      calls.push([name,input]);
      return {structuredContent:{summary:{},...name==='computer_inspect'?{observation}:{}}};
    }};
    const rpc={async request(method,{prompt}){
      assert.equal(method,'session/prompt');
      assert.doesNotMatch(JSON.stringify(prompt),/PRIVATE_REF|PRIVATE_FRAME/);
      const key=prompt.at(-1).text.match(/\["([a-f0-9]{20})","/)?.[1];
      assert.ok(key);
      assert.ok(host.append({type:'text',text:JSON.stringify([key,...calls.length?command:['inspect']])}));
      return {stopReason:'end_turn'};
    }};
    const host=createAcpComputerHost({rpc,sessionId:'s',signal:abort.signal,turnMcp,emit:e=>events.push(e),current:()=>true});
    if(allowed)await host.run('fixture',[]);
    else await assert.rejects(host.run('fixture',[]),/单步操作/);
    const ref=expected?.[1]?.cell||command[0]==='path'?{snapshot:'PRIVATE_FRAME'}:{token:'PRIVATE_REF'};
    assert.deepEqual(calls,[['computer_inspect',{}],...allowed?[['computer_'+expected[0],{...ref,...expected[1]}]]:[]]);
    assert.doesNotMatch(JSON.stringify(events),/PRIVATE_/);
  }
});

function customWindow(){
  const f=fixture();
  f.tree.push({role:'Button',label:'PRIVATE_BUTTON',enabled:true,element_token:'PRIVATE_NATIVE_BUTTON',element_index:3});
  return f;
}

async function customTurn(scenario){
  const f=customWindow(),events=[],cards=[],controller=new AbortController();
  const provider='acp-guest',runtime={command:process.execPath,prefixArgs:[customFixture,scenario],acpArgs:[]};
  const runner=new Runner({setting:(_key,fallback)=>fallback},{identity:()=> 'rt',resolve:()=>runtime},()=>{});
  const raw=scenario==='edit-default'?{}:{permissionMode:'default',...scenario==='legacy-switch'?{model:'demo-model'}:{}};
  const check=imageCheckId=>runner.computerAcpOptions(provider,{runtimeId:'rt'},raw,null,{retry:true,imageCheckId});
  let {options,failure}=await check();
  assert.ifError(failure);
  const support=()=>runner.computerRuntimeSupport(provider,{runtimeId:'rt'},options);
  if(['text-only','vision'].includes(scenario))assert.equal(support().imageCheckId,undefined);
  if(scenario==='edit-default')assert.equal(options.computerNativeMode,'accept-edits');
  if(['calibrated','wrong-image','verbose-image'].includes(scenario)){
    const {imageCheckId}=support();
    assert.ok(imageCheckId);
    assert.equal(options.computerObservation,'controls');
    const fresh=await check(imageCheckId);
    assert.ifError(fresh.failure);
    options=fresh.options;
    assert.equal(support().imageCheck,scenario==='calibrated'?'passed':'failed');
    assert.equal(support().imageCheckId,undefined);
    assert.match((await check(imageCheckId)).failure.reason,/检测状态已变更/);
  }
  const binding=runner.computerBinding({provider},null,null,'rt',options.model,options,'host');
  const [choice]=await f.gateway.list('chat',binding);
  await f.gateway.authorize('chat',choice.selectionToken,0,binding);
  const signal=controller.signal;
  if(binding.observation==='image'&&scenario!=='no-image'){
    const png=await sharp({create:{width:500,height:400,channels:3,background:'blue'}}).png().toBuffer();
    const call=f.driver.call;
    f.driver.call=async(...args)=>{
      const result=await call(...args);
      if(args[0]==='get_window_state'){
        Object.assign(result.structuredContent,{screenshot_composited:false,screenshot_width:500,screenshot_height:400,
          window_bounds:{x:10,y:10,width:500,height:400}});
        result.content[0].data=png.toString('base64');
      }
      return result;
    };
  }
  let current=true;
  const spec=f.gateway.prepare({chatId:'chat',binding,authorization:f.gateway.freeze({chatId:'chat',binding}),signal,
    requireNativeIdentity:true,capability:computerCapability(provider),runtimeCurrent:()=>current,stop(){},
    requestApproval:async(params,requestSignal,_timeout,detail)=>{
      cards.push({params,detail});
      if(scenario==='stop')controller.abort();
      if(scenario==='replace-cli'&&cards.length===2)current=false;
      if(['drift-during-approval','late-child','lost'].includes(scenario)){
        await new Promise((resolve,reject)=>{
          const timer=setTimeout(()=>reject(Error('card remained open')),4000);
          requestSignal.addEventListener('abort',()=>{clearTimeout(timer);resolve();},{once:true});
        });
        return false;
      }
      return scenario!=='deny-view'&&(scenario!=='reject'||cards.length===1);
    }});
  const endpoint=await openTurnMcp('computer-use',spec,signal);
  assert.equal(endpoint.http,undefined);
  let error;
  try{
    await runAcp({provider,runtime,options,signal,turnMcp:endpoint,authorizedModel:options.model,cwd:tmpdir(),
      prompt:'fixture request',setControl(){},emit:e=>events.push(e)});
  }catch(caught){error=caught;}
  finally{endpoint.close();}
  const mutations=f.calls.filter(row=>row.name!=='get_window_state');
  const snapshots=f.calls.filter(row=>row.name==='get_window_state');
  const redacted=JSON.stringify([events,cards.map(row=>row.params),error?.message]);
  assert.doesNotMatch(redacted,/PRIVATE_|private-fixture-session|image\/jpeg|agent_message_chunk/);
  assert.ok(cards.every(({params})=>params.defaultToNo&&params.compatibility==='host'));
  if(binding.observation==='controls')assert.ok(snapshots.every(({args})=>args.include_screenshot===false));
  return {f,events,mutations,snapshots,cards,error};
}

for(const scenario of ['click','legacy','legacy-switch','edit-default','multi','write','vision','point','wheel','drag','scroll','no-image','reject','deny-view',
  'calibrated','wrong-image','verbose-image','text-only','sandbox-off']){
  test('custom ACP host confirms each step without exposing a server, '+scenario,{timeout:30000},async()=>{
    const {f,mutations,snapshots,cards,error,events}=await customTurn(scenario);
    assert.ifError(error);
    const denied=['reject','deny-view'].includes(scenario);
    assert.equal(cards.length,scenario==='multi'?4:scenario==='deny-view'?1:2);
    assert.equal(mutations.length,denied?0:scenario==='multi'?2:1);
    assert.equal(events.filter(item=>item.type==='tool'&&item.status==='denied').length,denied?1:0);
    assert.ok(events.find(event=>event.type==='session')?.ephemeral);
    const vision=['vision','point','wheel','drag','no-image','calibrated'].includes(scenario);
    assert.equal(cards[0].params.toolName,vision?'查看窗口截图和控件':'查看窗口控件');
    if(scenario==='deny-view')return assert.equal(snapshots.length,0);
    assert.equal(snapshots[0].args.include_screenshot,vision);
    if(scenario==='write'){
      assert.equal(cards[1].detail.preview,'PRIVATE_WRITE');
      assert.equal(f.document,'PRIVATE_WRITE');
    }else if(scenario==='scroll'){
      assert.equal(mutations[0].name,'scroll');
      assert.equal(mutations[0].args.element_token,'PRIVATE_NATIVE_BUTTON');
      assert.equal(mutations[0].args.steps,-3);
      assert.equal(cards[1].detail.control.name,'PRIVATE_BUTTON');
    }else if(scenario==='wheel'||scenario==='drag'){
      const drag=scenario==='drag';
      const params={x:30,y:45,...drag?{toX:30,toY:120,durationMs:420}:{steps:2}};
      assert.deepEqual(cards[1].params.summary,params);
      assert.equal(mutations[0].name,drag?'drag':'scroll');
      assert.deepEqual(mutations[0].args,{pid:baseline.pid,window_id:baseline.hwnd,...params,delivery_mode:'background'});
    }else if(scenario==='point'){
      assert.deepEqual(cards[1].params.summary,{x:30,y:45});
      assert.deepEqual(mutations[0].args,{pid:baseline.pid,window_id:baseline.hwnd,x:30,y:45,delivery_mode:'background'});
    }else{
      assert.equal(cards[1].detail.control.name,'PRIVATE_BUTTON');
      for(const row of mutations)assert.equal(row.args.element_token,'PRIVATE_NATIVE_BUTTON');
    }
  });
}

for(const scenario of ['child','nested-child','foreign','native','request','model','mode','cancel','double','replay','bad-id',
  'foreign-meta','readonly-meta','mixed-mode','mixed-model','sandbox-drift',
  'reply-model','reply-mode','reply-child','reply-policy','reply-session',
  'bad-write','bad-length','bad-point','drift-during-approval','late-child','lost','stop','replace-cli','drift-on-open']){
  test('custom ACP cannot dispatch an unconfirmed action, '+scenario,{timeout:30000},async()=>{
    const {mutations,cards,snapshots,error}=await customTurn(scenario);
    assert.ok(error,scenario);
    assert.equal(mutations.length,0);
    const afterView=scenario.startsWith('reply-')||['replay','bad-id','bad-write','bad-length','bad-point','replace-cli'].includes(scenario);
    assert.equal(snapshots.length,afterView?1:0);
    assert.equal(cards.length,scenario==='replace-cli'?2:afterView||['drift-during-approval','late-child','lost','stop'].includes(scenario)?1:0);
  });
}

test('registered custom ACP uses local approvals, a temporary session and the ordinary chat path after revocation',
  {timeout:35000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'starport-custom-computer-'));
  const hub=createHub({dataDir:root,port:0}),f=customWindow();
  t.after(async()=>{await hub.close();await f.gateway.dispose();await rm(root,{recursive:true,force:true});});
  hub.runner.turnMcp.add('computer-fixture',f.gateway.prepare,f.gateway.capture);
  const {id:provider}=await hub.registry.createCustom({name:'Custom Trial',command:process.execPath,
    prefixArgs:[customFixture,'write'],args:[]});
  const chat=hub.store.newChat({provider,workspace:root,options:{[provider]:{model:'demo-model',permissionMode:'default'}}});
  const target=metadata=>hub.runner.computerTarget(chat.id,metadata||{});
  assert.equal((await target()).retryable,true);
  let status=await target({retryComputerCheck:true});
  for(let tries=0;status.checking&&tries<500;tries++){
    await new Promise(resolve=>setTimeout(resolve,25));
    status=await target();
  }
  assert.equal(status.supported,true,status.reason);
  assert.equal(status.binding.name,'Custom Trial');
  assert.equal(status.binding.approval,'ask');
  assert.equal(status.binding.observation,'controls');
  const binding={...status.binding,selectionKey:hub.runner.computerSelectionKey(chat.id)};
  const [choice]=await f.gateway.list(chat.id,binding);
  const {authorization}=await f.gateway.authorize(chat.id,choice.selectionToken,0,binding);
  const metadata={localDirect:true,computerAuthorizationVersion:authorization.version};
  const sent=await hub.runner.start(chat.id,'write the fixture',[],metadata);
  const run=hub.runner.active.get(chat.id);
  for(const name of ['查看窗口控件','向空白正文写入文字']){
    for(let tries=0;!run.approvals.size&&hub.runner.active.has(chat.id)&&tries<500;tries++)
      await new Promise(resolve=>setTimeout(resolve,20));
    const [card]=run.approvals.values();
    assert.equal(card?.params.toolName,name,hub.store.lastAssistant(chat.id)?.details?.error);
    assert.equal(card.method,'computer/gateway');
    const answer=source=>hub.runner.answer(chat.id,card.id,{runId:run.id,decision:'accept'},null,{source});
    await assert.rejects(answer('remote'),{status:403});
    assert.equal(f.document,'');
    assert.doesNotMatch(JSON.stringify(hub.runner.live(chat.id)),/PRIVATE_/);
    if(card.params.localDetail)assert.equal(hub.runner.computerApprovalDetail(chat.id,card.id,run.id).preview,'PRIVATE_WRITE');
    await answer('local');
    assert.equal(hub.runner.computerApprovalDetail(chat.id,card.id,run.id),null);
  }
  await sent.done;
  assert.equal(f.document,'PRIVATE_WRITE');
  assert.ok(!hub.store.session(chat.id,provider));
  assert.match(hub.store.lastAssistant(chat.id).content,/已写入/);
  const rows=hub.store.db.prepare('SELECT m.content,m.details,t.data FROM messages m LEFT JOIN message_traces t ON t.message_id=m.id WHERE m.chat_id=?').all(chat.id);
  assert.doesNotMatch(JSON.stringify(rows),/PRIVATE_|private-fixture-session/);
  assert.match(JSON.stringify(rows),/computer_write_text/);
  await f.gateway.revoke();
  await assert.rejects(hub.runner.start(chat.id,'stale',[],metadata),{status:409});
  await (await hub.runner.start(chat.id,'ordinary question')).done;
  assert.equal(hub.store.lastAssistant(chat.id).content,'normal reply');
  assert.equal(f.calls.filter(r=>r.name==='type_text').length,1);
});

async function grant(gateway){
  const [choice]=await gateway.list('chat');
  await gateway.authorize('chat',choice.selectionToken,gateway.publicState().version);
  const controller=new AbortController();
  const turn=gateway.prepare({chatId:'chat',authorization:gateway.freeze({chatId:'chat'}),runId:'turn',signal:controller.signal,requestApproval:async()=>true,stop(){}});
  const call=(name,args={})=>turn.call(name,args,controller.signal);
  return {turn,call,controller};
}

test('approval detail names the control and previews the write only for the local card',async()=>{
  const f=fixture();
  f.tree.push({role:'Button',label:'保'+String.fromCharCode(0x202e)+'存\n按钮',enabled:true,element_token:'save',element_index:3},
    {role:'Button',label:'SECRET_LABEL',enabled:true,element_token:'masked',element_index:4,is_password:true});
  const [choice]=await f.gateway.list('chat');
  await f.gateway.authorize('chat',choice.selectionToken,f.gateway.publicState().version);
  const controller=new AbortController(),requests=[];
  const turn=f.gateway.prepare({chatId:'chat',authorization:f.gateway.freeze({chatId:'chat'}),runId:'turn',signal:controller.signal,
    requestApproval:async(params,_signal,_timeout,detail)=>{requests.push({params,detail});return true;},stop(){}});
  const call=(name,args={})=>turn.call(name,args,controller.signal);
  const inspect=async()=>JSON.parse((await call('computer_inspect')).content[0].text.split('\n')[1]);
  let packet=await inspect();
  const byRole=role=>packet.controls.find(control=>control.role===role).token;
  assert.equal((await call('computer_click',{token:packet.controls.find(control=>control.label.startsWith('保')).token})).isError,undefined);
  packet=await inspect();
  await call('computer_click',{token:packet.controls.find(control=>control.role==='Button'&&!control.label.startsWith('保')).token});
  packet=await inspect();
  const longText='第一行\n'+String.fromCharCode(0x200b)+'字'.repeat(120);
  assert.equal((await call('computer_write_text',{token:byRole('Document'),text:longText})).isError,undefined);
  const [save,masked,write]=requests;
  assert.deepEqual(save.detail,{control:{type:'按钮',name:'保 存 按钮'}});
  assert.deepEqual(masked.detail,{control:{type:'按钮',name:''}});
  assert.equal(write.detail.control.type,'文档');
  assert.equal(write.detail.characters,longText.length);
  assert.equal(write.detail.preview,('第一行 '+'字'.repeat(120)).slice(0,80)+'...');
  // The approval event carries only counts and flags; names and text stay in the local detail.
  for(const {params} of requests){
    assert.equal(params.localDetail,true);
    assert.doesNotMatch(JSON.stringify(params),/保|SECRET_LABEL|字字|第一行/);
  }
  assert.equal(write.params.summary.characters,longText.length);
  controller.abort();
  await f.gateway.dispose();
});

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
  const snapshot=result.structuredContent.observation;
  assert.match(snapshot.note,/仅控件模式/);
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
  const chat=hub.store.newChat({provider:'codex',workspace:root,options:{codex:{model:'fixture-model',permissionMode:'ask',sandbox:'workspace-write'}}});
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
  const chat=hub.store.newChat({provider:'codex',workspace:root,options:{codex:{model:'fixture-model',permissionMode:'ask',sandbox:'workspace-write'}}});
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

function codexReply(parts){
  const text=parts.join('');
  return [...parts.flatMap(delta=>parseCodexActivity('item/agentMessage/delta',{itemId:'codex-text',delta})),
    ...parts.flatMap(delta=>parseCodexActivity('item/plan/delta',{itemId:'codex-plan',delta})),
    ...parseCodexActivity('turn/plan/updated',{turnId:'turn',explanation:text,plan:[{step:text,status:'pending'}]}),
    ...parseCodexActivity('turn/diff/updated',{turnId:'turn',diff:text})];
}

function claudeReply(parts){
  const state={};
  const events=[{type:'message_start',message:{id:'claude-message'}},
    {type:'content_block_start',index:0,content_block:{type:'text',text:''}},
    ...parts.map(text=>({type:'content_block_delta',index:0,delta:{type:'text_delta',text}})),
    {type:'content_block_stop',index:0}];
  return events.flatMap(event=>parseClaudeEvent({type:'stream_event',event},state));
}

function agyReply(parts){
  const state={};
  return [...parts.map(text_delta=>({event:'step_update',step_update:{step_type:'agent_response',step_index:1,text_delta}})),
    {event:'step_update',step_update:{step_type:'error_message',step_index:2,text:parts.join('')}}]
    .flatMap(event=>parseAntigravityEvent(event,state));
}

async function verifyProtectedActivity(t,provider,scenario,activityEvents){
  const root=await mkdtemp(join(tmpdir(),'starport-computer-echo-'));
  const f=fixture(),cardReady=Promise.withResolvers();
  const stream=new AbortController(),privateText='write-canary-9132';
  const registry={identity:()=> 'fixture-runtime',probe:async()=>({installed:true,loggedIn:true,version:'2.1.337',runtimeId:'fixture-runtime'}),
    models:async()=>({models:[{id:'fixture-model'}]}),resolve:()=>({command:process.execPath,prefixArgs:[]}),record(){}};
  const implementation=async({turnMcp,emit,signal})=>{
    turnMcp.confirmIdentity();
    for(const event of await activityEvents(['Wrote write-canary-','9132.']))emit(event);
    emit({type:'replace',text:'Wrote '+privateText+'.'});
    emit({type:'session',id:'protected-fixture-native'});
    const inspect=await turnMcp.call('computer_inspect',{},signal);
    const {controls}=JSON.parse(inspect.content[0].text.split('\n')[1]);
    emit({type:'tool',id:'live-window-write',server:turnMcp.name,name:'computer_write_text',status:'running'});
    const result=await turnMcp.call('computer_write_text',{token:controls.find(row=>row.editable).token,text:privateText},signal);
    signal.throwIfAborted();
    assert.equal(!!result.isError,scenario==='reject');
    if(scenario==='error')throw new Error('Tool failed after '+privateText);
    emit({type:'final-answer',text:'Wrote '+privateText+'.'});
  };
  const hub=createHub({dataDir:root,registry,port:0,implementations:{[provider]:implementation}});
  t.after(async()=>{stream.abort();await hub.close();await f.gateway.dispose();await rm(root,{recursive:true,force:true});});
  hub.runner.turnMcp.add('computer-fixture',context=>{
    const requestApproval=(...args)=>{
      const response=context.requestApproval(...args);
      cardReady.resolve();
      return response;
    };
    return {...f.gateway.prepare({...context,requestApproval}),transport:'direct'};
  },f.gateway.capture);
  const origin='http://127.0.0.1:'+await hub.listen();
  const headers={Origin:origin,'X-Hub-Token':hub.token,'Content-Type':'application/json'};
  const response=await fetch(origin+'/api/events',{headers,signal:stream.signal});
  const published=(async()=>{
    const decoder=new TextDecoder();
    let output='';
    for await(const bytes of response.body){
      output+=decoder.decode(bytes,{stream:true});
      if(output.includes('protected-fixture-finished'))return output;
    }
  })().catch(error=>{if(!stream.signal.aborted)throw error;});
  const chat=hub.store.newChat({provider,workspace:root,options:{[provider]:{model:'fixture-model',permissionMode:provider==='codex'?'ask':'default'}}});
  const {binding}=await hub.runner.computerTarget(chat.id,{});
  const [choice]=await f.gateway.list(chat.id,binding);
  const {authorization}=await f.gateway.authorize(chat.id,choice.selectionToken,f.gateway.publicState().version,binding);
  const sent=await hub.runner.start(chat.id,'write synthetic text',[],{localDirect:true,computerAuthorizationVersion:authorization.version});
  await Promise.race([cardReady.promise,sent.done.then(()=>assert.fail('No live gateway approval'))]);
  const run=hub.runner.active.get(chat.id),[card]=run.approvals.values();
  assert.equal(run.message.content,'');
  assert.equal(run.message.details.tools.find(row=>row.id==='live-window-write')?.status,'running');
  const rows=()=>hub.store.db.prepare(`SELECT m.content,m.details,t.data AS trace FROM messages m
    LEFT JOIN message_traces t ON t.message_id=m.id WHERE m.chat_id=?`).all(chat.id);
  assert.doesNotMatch(JSON.stringify(rows()),/write-canary-/);
  assert.doesNotMatch(JSON.stringify(hub.runner.live(chat.id)),/write-canary-/);
  if(scenario==='cancel')await hub.runner.stop(chat.id);
  else{
    const decision=scenario==='reject'?'decline':'accept';
    const approval=await fetch(origin+'/api/chats/'+chat.id+'/approval',{method:'POST',headers,body:JSON.stringify({id:card.id,runId:run.id,decision})});
    assert.equal(approval.status,200,await approval.text());
  }
  await sent.done;
  hub.runner.broadcast('refresh',{chatId:chat.id,checkpoint:'protected-fixture-finished'});
  assert.equal(f.document,['approve','error'].includes(scenario)?privateText:'');
  const answer=hub.store.messages(chat.id,{trace:true}).at(-1);
  assert.equal(answer.status,scenario==='error'?'error':scenario==='cancel'?'interrupted':'complete');
  assert.equal(answer.content,'Wrote [电脑操作文字已隐藏].');
  const activity=JSON.stringify(answer.details.activity),sse=await published;
  assert.match(activity,/电脑操作文字已隐藏/);
  assert.ok(!answer.details.activity.some(row=>row.kind==='thinking'));
  if(provider==='codex')assert.equal(answer.details.activity.find(row=>row.nativeType==='turnPlan').plan[0].step,answer.content);
  assert.match(sse,/computer\/gateway/);
  assert.match(sse,/live-window-write/);
  assert.match(sse,/电脑操作文字已隐藏/);
  assert.ok(rows().some(row=>row.trace?.includes('电脑操作文字已隐藏')));
  for(const medium of [sse,JSON.stringify(rows()),JSON.stringify(answer)])assert.doesNotMatch(medium,/write-canary-/);
  let reads=0;
  hub.runner.activityHistory={read(){reads++;return {messages:[]};}};
  const emptyActivity={...answer,details:{...answer.details,activity:[],tools:[]}};
  await hub.runner.prepareMessages(chat.id,[emptyActivity]);
  assert.equal(reads,0);
  assert.deepEqual(emptyActivity.details.activity,[]);
}

for(const [provider,parse] of [['codex',codexReply],['claude',claudeReply]]){
  for(const scenario of ['approve','reject','cancel','error']){
    test(`${provider} native reply and activity stay private on ${scenario}`,{timeout:10000},t=>
      verifyProtectedActivity(t,provider,scenario,parse));
  }
}

test('protected activities use one filter for all provider event shapes',{timeout:10000},t=>{
  const activityEvents=async parts=>{
    const text=parts.join(''),model='activity-model';
    const server=createServer((req,res)=>{
      req.resume();
      if(req.url==='/api/chat')return res.end(JSON.stringify({model,done:true,message:{content:text,thinking:text}})+'\n');
      res.end(JSON.stringify(req.url==='/api/tags'?{models:[{name:model}]}:{capabilities:['completion','thinking']}));
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(()=>{server.closeAllConnections();server.close();});
    const fixturePath=fileURLToPath(new URL('./fixtures/computer-use-activity.mjs',import.meta.url));
    const cliRuntime=wire=>({command:process.execPath,prefixArgs:[fixturePath,wire,text]});
    const parsers=[...['qwen','codebuddy','antigravity'].map(provider=>[runAcp,{provider,runtime:cliRuntime('acp')}]),
      [runZCode,{provider:'zcode',runtime:cliRuntime('zcode')}],
      [runOllama,{provider:'ollama',runtime:{env:{OLLAMA_HOST:`http://127.0.0.1:${server.address().port}`}},options:{model}}]];
    const decoded=await Promise.all(parsers.map(async([run,params])=>{
      const events=[];
      await run({cwd:process.cwd(),prompt:'Synthetic parser fixture',options:{},signal:t.signal,
        emit:event=>events.push(event),setControl(){},...params});
      assert.ok(events.some(event=>event.type==='final-answer'&&event.text===text),params.provider);
      assert.ok(events.some(event=>event.type==='activity'&&event.item.kind==='thinking'),params.provider);
      return events.filter(event=>['activity','delta','replace','final-answer'].includes(event.type));
    }));
    return [...[codexReply,claudeReply,agyReply].flatMap(parse=>parse(parts)),...decoded.flat()];
  };
  return verifyProtectedActivity(t,'codex','approve',activityEvents);
});

test('the same partner can use a native model alias or change effort, but switching models requires a fresh grant',async t=>{
  const root=await mkdtemp(join(tmpdir(),'starport-computer-model-'));
  const model='claude-opus-4-8',effort={source:'native',choices:[{value:'low'},{value:'high'}]};
  const registry={identity:()=> 'claude-fixture',probe:async()=>({installed:true,loggedIn:true,version:'2.1.337',runtimeId:'claude-fixture'}),resolve:()=>({command:process.execPath,prefixArgs:[]}),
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
    if(selected.model!==model){
      await assert.rejects(hub.runner.start(chat.id,'fixture run',[],{localDirect:true,computerAuthorizationVersion:authorization.version}),
        {code:'computer_authorization_changed'});
      continue;
    }
    await hub.runner.start(chat.id,'fixture run',[],{localDirect:true,computerAuthorizationVersion:authorization.version});
    await hub.runner.active.get(chat.id)?.done;
    const answer=hub.store.messages(chat.id).at(-1);
    assert.equal(answer.content,'mounted');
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
    if(!sameModel){
      await assert.rejects(hub.runner.start(chat.id,'fixture run',[],{localDirect:true,computerAuthorizationVersion:authorization.version}),
        {code:'computer_authorization_changed'});
      continue;
    }
    await hub.runner.start(chat.id,'fixture run',[],{localDirect:true,computerAuthorizationVersion:authorization.version});
    await hub.runner.active.get(chat.id)?.done;
    const answer=hub.store.messages(chat.id).at(-1);
    assert.equal(answer.content,'mounted');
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

test('three identical HTTP requests can only use the approval of the specific waiting request',{timeout:5000},async t=>{
  const f=fixture(),binding={provider:'claude',companionId:'claude-one',runtimeId:'local-v1'};
  const [choice]=await f.gateway.list('chat',binding);
  await assert.rejects(()=>f.gateway.authorize('chat',choice.selectionToken,f.gateway.publicState().version,{...binding,companionId:'claude-two'}),/selection_expired/);
  const [actual]=await f.gateway.list('chat',binding);
  await f.gateway.authorize('chat',actual.selectionToken,f.gateway.publicState().version,binding);
  const controller=new AbortController(),cards=[],arrivals=Array.from({length:3},()=>Promise.withResolvers());
  const turn=f.gateway.prepare({chatId:'chat',binding,authorization:f.gateway.freeze({chatId:'chat',binding}),
    runId:'gateway-run',capability:{transport:'headers'},signal:controller.signal,stop(){},
    requestApproval(_params,signal){
      const card=Promise.withResolvers();
      signal.addEventListener('abort',()=>card.resolve(false),{once:true});
      arrivals[cards.length]?.resolve(card);
      cards.push(card);
      return card.promise;
    }});
  const endpoint=await openTurnMcp('computer-use',turn,controller.signal);
  t.after(async()=>{controller.abort();endpoint.close();await f.gateway.dispose();});
  const headers={...Object.fromEntries(endpoint.http.headers.map(h=>[h.name,h.value])),Accept:'application/json, text/event-stream','Content-Type':'application/json'};
  const tool=async(name,args)=> (await (await fetch(endpoint.url,{method:'POST',headers,
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})})).json()).result;
  const inspect=await tool('computer_inspect',{});
  const args={token:inspect.structuredContent.observation.controls[0].token,text:'本次批准正文'};
  const first=tool('computer_write_text',args);
  const firstCard=await arrivals[0].promise;
  const second=tool('computer_write_text',args);
  const secondCard=await arrivals[1].promise;
  const third=tool('computer_write_text',args);
  const thirdCard=await arrivals[2].promise;
  thirdCard.resolve(true);
  assert.equal((await third).isError,undefined);
  firstCard.resolve(false);
  secondCard.resolve(false);
  for(const unapproved of [first,second])
    assert.equal((await unapproved).structuredContent.summary.errorCode,'approval_required');
  assert.equal(cards.length,3);
  assert.equal(f.calls.filter(row=>row.name==='type_text').length,1);
  assert.equal(f.document,args.text);
});

for(const compatibility of ['verified','compatible'])test(
  'auto-approving permission modes run inspect, click and write without host cards ('+compatibility+')',{timeout:5000},async t=>{
    const f=fixture(),binding={provider:'antigravity',companionId:'gemini',runtimeId:'local',modelId:'gemini-4-neon',
      mode:'auto',approval:'auto',compatibility};
    const [choice]=await f.gateway.list('chat',binding);
    await f.gateway.authorize('chat',choice.selectionToken,f.gateway.publicState().version,binding);
    assert.equal(f.gateway.publicState().authorization.approval,'auto');
    const controller=new AbortController();
    let cards=0;
    const turn=f.gateway.prepare({chatId:'chat',binding,authorization:f.gateway.freeze({chatId:'chat',binding}),
      runId:'auto-run',capability:{transport:'headers'},signal:controller.signal,stop(){},
      requestApproval:async()=>{cards++;return false;}});
    const endpoint=await openTurnMcp('computer-use',turn,controller.signal);
    t.after(async()=>{controller.abort();endpoint.close();await f.gateway.dispose();});
    const headers={...Object.fromEntries(endpoint.http.headers.map(h=>[h.name,h.value])),Accept:'application/json, text/event-stream','Content-Type':'application/json'};
    const tool=async(name,args)=> (await (await fetch(endpoint.url,{method:'POST',headers,
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})})).json()).result;
    const inspect=await tool('computer_inspect',{});
    assert.equal(inspect.isError,undefined,JSON.stringify(inspect.structuredContent));
    const token=inspect.structuredContent.observation.controls[0].token;
    const clicked=await tool('computer_click',{token});
    assert.equal(clicked.isError,undefined,JSON.stringify(clicked.structuredContent));
    // A click consumes the snapshot, so the partner inspects again before writing.
    const fresh=(await tool('computer_inspect',{})).structuredContent.observation.controls[0].token;
    const written=await tool('computer_write_text',{token:fresh,text:'自动批准正文'});
    assert.equal(written.isError,undefined,JSON.stringify(written.structuredContent));
    assert.equal(cards,0);
    assert.equal(f.document,'自动批准正文');
    // Authorization limits still apply without cards: a second write into the now non-empty editor is refused.
    const again=(await tool('computer_inspect',{})).structuredContent.observation.controls[0].token;
    assert.equal((await tool('computer_write_text',{token:again,text:'覆盖'})).isError,true);
    assert.equal(f.document,'自动批准正文');
  });

for(const waitForDriver of [false,true])test(
  waitForDriver?'CodeBuddy loses an unconfirmed model while a write waits at the driver boundary':
    'CodeBuddy drift to DeepSeek closes MCP immediately after approval',
  {timeout:14000},async t=>{
    const root=await mkdtemp(join(tmpdir(),'starport-computer-drift-'));
    const trigger=join(root,'send-model-update'),nativeReady=join(root,'native-ready'),f=fixture(),controller=new AbortController();
    const binding={provider:'codebuddy',companionId:'hunyuan',runtimeId:'local',modelId:'hy4std'};
    const [choice]=await f.gateway.list('chat',binding);
    await f.gateway.authorize('chat',choice.selectionToken,f.gateway.publicState().version,binding);
    const spec=f.gateway.prepare({chatId:'chat',binding,authorization:f.gateway.freeze({chatId:'chat',binding}),
      runId:'native-run',transport:'headers',signal:controller.signal,requestApproval:async()=>true});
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
    const run=runAcp({provider:'codebuddy',runtime:{command:process.execPath,
      prefixArgs:[fileURLToPath(new URL('./fixtures/computer-use-acp.mjs',import.meta.url))],
      env:{STARPORT_COMPUTER_ACP_CASE:waitForDriver?'drift-unknown':'drift-deepseek',
        STARPORT_COMPUTER_ACP_DRIFT_FILE:trigger,STARPORT_COMPUTER_ACP_NATIVE_READY:nativeReady,STARPORT_COMPUTER_ACP_ACTION_TOKEN:args.token}},
      options:{model:'hy4std',permissionMode:'default'},authorizedModel:'hy4std',session:'fixture-session',cwd:root,prompt:'synthetic',
      turnMcp:endpoint,signal:controller.signal,emit(){},setControl(){}});
    const failed=assert.rejects(run,error=>error.code==='computer_authorization_changed'&&error.beforeLaunch===false&&
      /实际模型已变更或无法确认/.test(error.message));
    async function waitForNativePermission(){
      for(let attempt=0;attempt<350;attempt++){
        if(await readFile(nativeReady,'utf8').catch(()=>null)==='forwarded')return;
        await new Promise(resolve=>setTimeout(resolve,10));
      }
      assert.fail('Native tool was never forwarded');
    }
    await Promise.race([waitForNativePermission(),run]);
    let write;
    if(waitForDriver){
      write=rpc('tools/call',{name:'computer_write_text',arguments:args}).catch(()=>undefined);
      await Promise.race([entered.promise,run]);
    }
    await writeFile(trigger,'fixture update');
    await failed;
    assert.equal(f.gateway.publicState().authorization,null);
    await assert.rejects(rpc('tools/call',{name:'computer_inspect',arguments:{}}));
    await assert.rejects(rpc('tools/call',{name:'computer_write_text',arguments:args}));
    release.resolve();
    if(write)assert.equal(await write,undefined);
    const after=await spec.call('computer_inspect',{},controller.signal);
    assert.equal(after.structuredContent.summary.errorCode,'authorization_revoked');
    assert.equal(f.document,'');
    assert.equal(f.calls.filter(row=>row.name==='type_text').length,0);
  });


// This profile uses the common ACP path, with no CodeBuddy or agy launch or event hooks.
const standardAcp={path:'acp',transport:'headers',modes:['default','plan'],verifiedVersions:['1.2.3'],approvalTimeoutMs:500,
  acp:{args:['acp'],freshSession:true,isolationEvidence:{capabilities:{subagents:false},config:{delegation:['disabled']}}}};
for(const scenario of ['actions','unnamed','new-wrapper','unannounced','timeout','stop','drift','mode-drift','mode-unconfirmed','late-verified','late-compatible','late-verified-approved','late-compatible-approved'])test(
  'standard ACP can use a descriptor alone: '+scenario,{timeout:20000},async t=>{
    const f=fixture(),controller=new AbortController(),chatId='standard-chat',provider='fixture-acp';
    const root=await mkdtemp(join(tmpdir(),'starport-standard-acp-'));
    const log=join(root,'probe.log'),lateFile=join(root,'late-child');
    t.after(()=>rm(root,{recursive:true,force:true}));
    const version=scenario.startsWith('late-verified')?'1.2.3':'1.2.4';
    const registryId='standard',completed=Promise.withResolvers();
    const runtimeFixture=fileURLToPath(new URL('./fixtures/computer-use-acp.mjs',import.meta.url));
    const options={model:'fixture-model',permissionMode:scenario==='mode-unconfirmed'?'plan':'default'};
    const registry={identity:()=>registryId,resolve:()=>({command:process.execPath,prefixArgs:[runtimeFixture],
      env:{STARPORT_COMPUTER_ACP_CASE:'standard-probe',STARPORT_COMPUTER_ACP_COMPAT_LOG:log}}),
      probe:async()=>({runtimeId:registryId,version})};
    const runner=new Runner({setting:(_key,fallback)=>fallback,chat:()=>({provider,workspace:root})},registry,
      event=>{if(event==='plugin-event')completed.resolve();});
    const descriptors=new Map([[provider,standardAcp]]);
    runner.computerCapability=id=>descriptors.get(id)??computerCapability(id);
    runner.turnOptions=()=>({options});
    const run={id:'standard-run',chatId,provider,controller,approvals:new Map(),inputChain:Promise.resolve()};
    runner.active.set(chatId,run);
    if(version==='1.2.4'){
      assert.equal((await runner.computerTarget(chatId,{})).checking,true);
      await completed.promise;
      assert.equal(await readFile(log,'utf8'),'initialize\nsession/new\n');
    }
    const target=await runner.computerTarget(chatId,{});
    assert.equal(target.supported,true);
    assert.equal(target.compatibility,version==='1.2.3'?'verified':'compatible');
    const binding=target.binding;
    const [selected]=await f.gateway.list(chatId,binding);
    await f.gateway.authorize(chatId,selected.selectionToken,0,binding);
    const events=[],cards=[],waiting=Promise.withResolvers();
    const doesWrite=['actions','unnamed','new-wrapper','unannounced'].includes(scenario);
    const entered=Promise.withResolvers(),release=Promise.withResolvers();
    if(scenario.endsWith('-approved')){
      const operation=version==='1.2.3'?'type_text':'get_window_state';
      const driverCall=f.driver.call;
      f.driver.call=async(name,input,identity,guard,verify)=>{
        if(name===operation){await verify();entered.resolve();await release.promise;guard();}
        return driverCall(name,input,identity,guard,verify);
      };
      t.after(()=>release.resolve());
    }
    const emit=event=>{
      events.push(event);
      if(event.type==='approval'){
        cards.push(event.request);
        run.approvals.set(event.request.id,event.request);
        waiting.resolve(event.request);
        if(doesWrite)queueMicrotask(async()=>{
          const decision=[1,3].includes(cards.length)?'accept':'decline';
          const args=[chatId,event.request.id,{decision,runId:run.id},null];
          await assert.rejects(runner.answer(...args,{source:'remote'}),{status:403});
          await runner.answer(...args,{source:'local'});
        });
      }
      if(event.type==='approval-resolved')run.approvals.delete(event.id);
    };
    const spec=f.gateway.prepare({chatId,binding,capability:standardAcp,requireNativeIdentity:true,
      authorization:f.gateway.freeze({chatId,binding}),runId:run.id,signal:controller.signal,
      requestApproval:(params,signal,timeoutMs)=>runner.requestComputerApproval(run,emit,params,signal,timeoutMs),stop:()=>controller.abort()});
    const endpoint=run.turnMcp=await openTurnMcp('computer-use',spec,controller.signal);
    t.after(async()=>{controller.abort();endpoint.close();await f.gateway.dispose();});
    const runtime={command:process.execPath,prefixArgs:[fileURLToPath(new URL('./fixtures/computer-use-acp.mjs',import.meta.url))],
      env:{STARPORT_COMPUTER_ACP_CASE:'standard-'+scenario,STARPORT_COMPUTER_ACP_DRIFT_FILE:lateFile}};
    const running=runAcp({provider:run.provider,capability:standardAcp,runtime,runtimeVersion:version,options,
      authorizedModel:'fixture-model',cwd:process.cwd(),signal:controller.signal,prompt:'SYNTHETIC',turnMcp:endpoint,
      emit,setControl:control=>run.control=control});
    const count=()=>f.calls.filter(row=>row.name==='type_text').length;
    if(doesWrite||scenario==='timeout')await running;
    else if(scenario==='stop'){
      const ended=assert.rejects(running,error=>error.canceled);
      const card=await Promise.race([waiting.promise,running]);
      await f.gateway.revoke({stopConversation:true});
      await ended;
      await assert.rejects(runner.answer(chatId,card.id,{decision:'accept',runId:run.id},null,{source:'local'}));
    }else{
      const ended=assert.rejects(running,error=>error.code==='computer_authorization_changed'&&
        error.beforeLaunch===(scenario==='mode-unconfirmed'));
      if(scenario.startsWith('late-')){
        const card=await Promise.race([waiting.promise,running]);
        if(scenario.endsWith('-approved')){
          await runner.answer(chatId,card.id,{decision:'accept',runId:run.id},null,{source:'local'});
          await Promise.race([entered.promise,running]);
        }
        await writeFile(lateFile,'attribution ready');
        await ended;
        release.resolve();
        await assert.rejects(runner.answer(chatId,card.id,{decision:'accept',runId:run.id},null,{source:'local'}));
      }else await ended;
      assert.equal(f.gateway.publicState().authorization,null);
    }
    assert.equal(count(),doesWrite?1:0);
    if(doesWrite){
      assert.equal(events.find(event=>event.type==='session')?.ephemeral,true);
      assert.deepEqual(cards.map(card=>card.params.toolName),['查看窗口截图和控件',...Array(3).fill('向空白正文写入文字')]);
      assert.ok(cards.every(card=>card.params.defaultToNo&&card.params.compatibility==='compatible'));
      assert.deepEqual(cards[2].params.summary,{characters:4});
      assert.equal(f.document,'TEST');
      endpoint.close();
      await runAcp({provider:run.provider,capability:standardAcp,runtime:{...runtime,env:{STARPORT_COMPUTER_ACP_CASE:'standard-ordinary'}},
        options,session:'fixture-session',prompt:'SYNTHETIC',cwd:process.cwd(),emit,setControl(){}});
      assert.ok(events.some(event=>event.type==='final-answer'&&event.text==='unmounted'));
    }
    assert.doesNotMatch(JSON.stringify(events),/PRIVATE_CANARY/);
    assert.equal(run.approvals.size,0);
  });

for(const scenario of ['ask','full-access','auto-review','model-mismatch','mode-mismatch','rerouted','native-computer-use'])test(
  'Codex computer gateway and native identity: '+scenario,{timeout:12000},async t=>{
    const f=fixture(),controller=new AbortController(),chatId='codex-computer';
    const runner=new Runner({setting:(_key,fallback)=>fallback},{},()=>{});
    const run={id:'codex-run',chatId,provider:'codex',controller,approvals:new Map(),inputChain:Promise.resolve()};
    runner.active.set(chatId,run);
    const permissionMode=scenario==='rerouted'?'ask':scenario==='ask'||scenario==='auto-review'?scenario:'full-access';
    const binding={provider:'codex',runtimeId:'codex-fixture',modelId:'test-model',compatibility:'verified',
      approval:computerApproval('codex',{permissionMode})};
    const [selected]=await f.gateway.list(chatId,binding);
    await f.gateway.authorize(chatId,selected.selectionToken,0,binding);
    const cards=[],details=[];
    const emit=event=>{
      if(event.type==='approval'){
        cards.push(event.request);
        details.push(runner.computerApprovalDetail(chatId,event.request.id,run.id));
        run.approvals.set(event.request.id,event.request);
        if(scenario!=='rerouted')queueMicrotask(()=>{
          const decision=cards.length===2?'accept':'decline';
          void runner.answer(chatId,event.request.id,{decision,runId:run.id},null,{source:'local'});
        });
      }
      if(event.type==='approval-resolved')run.approvals.delete(event.id);
    };
    const spec=f.gateway.prepare({chatId,binding,requireNativeIdentity:true,authorization:f.gateway.freeze({chatId,binding}),
      runId:run.id,signal:controller.signal,requestApproval:(params,signal,timeoutMs,detail)=>runner.requestComputerApproval(run,emit,params,signal,timeoutMs,detail)});
    const endpoint=run.turnMcp=await openTurnMcp('computer-use',spec,controller.signal);
    t.after(async()=>{controller.abort();endpoint.close();await f.gateway.dispose();});
    assert.equal(endpoint.http,undefined);
    const running=runCodex({runtime:{command:process.execPath,prefixArgs:[fileURLToPath(new URL('./fixtures/codex-rpc.mjs',import.meta.url))],
      env:{STARPORT_CODEX_COMPUTER_CASE:scenario}},options:{model:'test-model',permissionMode},
      authorizedModel:'test-model',prompt:'SYNTHETIC',cwd:process.cwd(),turnMcp:endpoint,
      signal:controller.signal,emit,setControl:control=>run.control=control});
    const mountedState=runner.state(chatId,null,[]);
    assert.equal(mountedState.inputReady,false);
    assert.equal(mountedState.inputMode,null);
    assert.deepEqual(mountedState.steerableQueueIds,[]);
    const normal=['ask','full-access','auto-review'].includes(scenario);
    if(normal){
      await running;
      assert.equal(f.document,'CODEX');
      // Only ask mode shows host cards; full access and auto review follow the user's choice.
      assert.equal(cards.length,scenario==='ask'?2:0);
      assert.ok(cards.every(card=>card.method==='computer/gateway'&&card.params.defaultToNo&&card.params.summary.characters===5));
      // The preview reaches only the local detail route; the approval event never carries it.
      assert.doesNotMatch(JSON.stringify(cards),/CODEX/);
      if(scenario==='ask'){
        assert.ok(cards.every(card=>card.params.localDetail===true));
        assert.ok(details.every(detail=>detail?.preview==='CODEX'&&detail.characters===5));
        assert.equal(runner.computerApprovalDetail(chatId,cards[0].id,run.id),null);
        assert.equal(run.computerApprovalDetails.size,0);
      }
    }else if(scenario==='native-computer-use'){
      await assert.rejects(running,/无法确认电脑操作的隔离配置/);
      assert.equal(f.document,'');
    }else{
      await assert.rejects(running,error=>error.code==='computer_authorization_changed'&&
        error.beforeLaunch===(scenario!=='rerouted'));
      assert.equal(f.document,'');
      assert.equal(f.gateway.publicState().authorization,null);
    }
    assert.equal(f.calls.filter(call=>call.name==='type_text').length,normal?1:0);
    assert.equal(run.approvals.size,0);
  });

const dshSelection={provider:'test-service',model:'test-model'};
async function dshFixture(t,scenario){
  const root=await mkdtemp(join(tmpdir(),'starport-dsh-test-')),log=join(root,'trace');
  t.after(()=>rm(root,{recursive:true,force:true}));
  const runtime={command:process.execPath,prefixArgs:[fileURLToPath(new URL('./fixtures/deepseek-computer-rpc.mjs',import.meta.url))],
    env:{STARPORT_DSH_CASE:scenario,STARPORT_DSH_LOG:log}};
  return {root,runtime,log,trace:async()=>(await readFile(log,'utf8')).trim().split('\n').map(row=>JSON.parse(row))};
}

test('DSH capability is bound to the service, model and native rights, independent of release numbers',async t=>{
  const {runtime,trace}=await dshFixture(t,'normal');
  let id='runtime-A',version='unknown';
  const registry={identity:()=>id,resolve:()=>runtime,probe:async()=>({installed:true,version,runtimeId:id})};
  const options={...dshSelection},ready=Promise.withResolvers();
  const chat={provider:'deepseek',options:{deepseek:options}};
  const runner=new Runner({setting:(_k,v)=>v,chat:()=>chat},registry,()=>ready.resolve());
  runner.turnOptions=()=>({options});
  t.after(()=>runner.close());
  const target=()=>runner.computerTarget('chat',{});
  assert.ok((await Promise.all([target(),target()])).every(result=>result.checking));
  await ready.promise;
  const first=await target();
  assert.equal(first.compatibility,'native');
  assert.equal(first.binding.approval,'ask');
  version='50.0.0-next.1';
  assert.deepEqual((await target()).binding,first.binding);
  const source=runner.computerSelectionKey('chat');
  options.provider='another-service';
  assert.notEqual(runner.computerSelectionKey('chat'),source);
  const next=await runner.computerOptions('deepseek',await registry.probe(),options);
  assert.equal(next.options.computerNativeMode,'workspace-write');
  assert.notEqual((await target()).binding.toolPolicy,first.binding.toolPolicy);
  id='replaced-program';
  assert.equal((await target()).checking,true);
  await runner.computerOptions('deepseek',await registry.probe(),options);
  const entries=await trace();
  assert.deepEqual(entries.filter(row=>row.method).map(row=>row.method),Array(3).fill(['initialize','shutdown']).flat());
  for(const entry of entries.filter(row=>row.file))await assert.rejects(readFile(entry.file),{code:'ENOENT'});
  const effective=first.binding;
  assert.equal(effective.observation,'image');
  const readOnly={...next.options,computerSandbox:'read-only'};
  assert.match(computerSupport({provider:'deepseek',options:readOnly}).reason,/不能修改文件/);
  assert.equal(computerSupport({provider:'deepseek',options:{...next.options,computerToolPolicy:'unknown'}}).supported,false);
  assert.equal(computerApproval('deepseek',{...next.options,computerToolPolicy:'never'}),'ask');
  assert.equal(computerApproval('deepseek',{...next.options,computerSandbox:'danger-full-access',computerNativeMode:'auto'}),'auto');
});

test('DSH native tool images can only be replayed inside the same window grant',async t=>{
  const f=fixture(),rounds=[];
  let hub;
  t.after(async()=>{await hub?.close();await f.gateway.dispose();});
  const {root,runtime}=await dshFixture(t,'ask');
  const registry={identity:()=> 'fixture-runtime',resolve:()=>runtime,record(){},
    probe:async()=>({installed:true,runtimeId:'fixture-runtime'}),
    models:async()=>({models:[{id:dshSelection.model,provider:dshSelection.provider}]})};
  const implementation=async({session,turnMcp,emit,prompt})=>{
    const id=session||'hub-fresh-'+rounds.length;
    rounds.push({session,id,prompt});
    emit({type:'session',id});
    turnMcp?.confirmIdentity();
    emit({type:'delta',text:'safe answer '+rounds.length});
  };
  hub=createHub({dataDir:root,registry,port:0,implementations:{deepseek:implementation}});
  hub.runner.turnMcp.add('computer-fixture',f.gateway.prepare,f.gateway.capture);
  const chat=hub.store.newChat({provider:'deepseek',workspace:root,options:{deepseek:dshSelection}});
  await hub.runner.computerOptions('deepseek',await registry.probe(),dshSelection);
  const grant=async()=>{
    const {binding}=await hub.runner.computerTarget(chat.id,{});
    const [choice]=await f.gateway.list(chat.id,binding);
    const state=await f.gateway.authorize(chat.id,choice.selectionToken,f.gateway.publicState().version,binding);
    return state.authorization.version;
  };
  const send=async computerAuthorizationVersion=>{
    const turn=await hub.runner.start(chat.id,'continue',[],{localDirect:true,computerAuthorizationVersion});
    await turn.done;
    const answer=hub.store.messages(chat.id).at(-1);
    assert.equal(answer.status,'complete',answer.content);
    return rounds.at(-1);
  };
  const first=await grant();
  const initial=await send(first);
  assert.equal((await send(first)).session,initial.id);
  const second=await grant();
  const changed=await send(second);
  assert.equal(changed.session,undefined);
  assert.match(changed.prompt,/safe answer 2/);
  assert.equal((await send(second)).session,changed.id);
  await f.gateway.revoke();
  const normal=await send();
  assert.equal(normal.session,undefined);
  assert.match(normal.prompt,/safe answer 4/);
  assert.equal((await send()).session,normal.id);
  assert.equal((await send(await grant())).session,undefined);
});

test('DSH missing scoped tools cannot pass detection or change ordinary sends',async t=>{
  const {root,runtime,trace}=await dshFixture(t,'no-scope');
  await assert.rejects(probeDeepseekComputer(runtime,dshSelection,t.signal),{code:'computer_authorization_changed'});
  const events=[];
  await runDeepseek({runtime,options:dshSelection,deepseekModel:{id:dshSelection.model,provider:dshSelection.provider},
    cwd:root,prompt:'ordinary',signal:t.signal,emit:e=>events.push(e),setControl(control){assert.equal(control.inputMode,'queue');}});
  assert.equal(events.find(e=>e.type==='final-answer').text,'OK');
  assert.equal((await trace()).filter(row=>row.file).length,1);
  assert.deepEqual((await trace()).find(row=>row.prompt).main,[]);
});

for(const scenario of ['ask','deny','full','text','resume','legacy','plan','child-session','service-changed','model-changed',
  'bad-header','unrestricted','broken-resume','child-call','nested','drift','permission','stop','cancel','native-error']){
  test('DSH SDK with real scoped plugin and gateway: '+scenario,{timeout:17000},async t=>{
    const {root,runtime,trace,log}=await dshFixture(t,scenario);
    const f=fixture(),events=[],cards=[],waiting=Promise.withResolvers(),controller=new AbortController();
    t.after(async()=>{controller.abort();await f.gateway.dispose();});
    const includeImage=scenario!=='text';
    const identity={...dshSelection,preset:scenario==='full'?'danger-full-access':'workspace-write',
      sandbox:scenario==='full'?'danger-full-access':'workspace-write',approval:scenario==='full'?'never':'ask',
      observation:includeImage?'image':'controls'};
    const options=deepseekComputerOptions(dshSelection,identity);
    const binding={provider:'deepseek',modelId:options.model,compatibility:'native',mode:identity.preset,
      approval:computerApproval('deepseek',options),observation:identity.observation};
    const [choice]=await f.gateway.list('chat',binding);
    await f.gateway.authorize('chat',choice.selectionToken,0,binding);
    if(scenario==='ask'){
      const original=f.driver.call;
      const png=await sharp({create:{width:10,height:10,channels:3,background:'blue'}}).png().toBuffer();
      f.driver.call=async(...args)=>{
        const result=await original(...args);
        if(args[0]==='get_window_state'){
          Object.assign(result.structuredContent,{screenshot_composited:false,screenshot_width:10,screenshot_height:10});
          result.content[0].data=png.toString('base64');
        }
        return result;
      };
    }
    const wait=['drift','permission','stop','cancel'].includes(scenario);
    const requestApproval=(params,signal,_timeout,detail)=>{
      cards.push(params);assert.equal(detail.preview,'private-dsh-body');
      if(!wait)return scenario!=='deny';
      waiting.resolve(signal);
      return new Promise(resolve=>signal.addEventListener('abort',()=>resolve(false),{once:true}));
    };
    const spec=f.gateway.prepare({chatId:'chat',binding,authorization:f.gateway.freeze({chatId:'chat',binding}),
      requireNativeIdentity:true,signal:controller.signal,requestApproval,stop(){controller.abort();}});
    const turnMcp=await openTurnMcp('computer-use',spec,controller.signal);
    assert.equal(turnMcp.token,undefined);
    const resume=['resume','broken-resume','legacy'].includes(scenario);
    const session=resume?'native-session':undefined;
    const run=runDeepseek({runtime,options,turnMcp,authorizedModel:options.model,session,
      deepseekModel:{id:options.model,provider:options.provider},freshPrompt:async()=>'safe handoff',
      prompt:'use the fixture',cwd:root,signal:controller.signal,emit:e=>events.push(e),
      setControl(control){assert.equal(control.steer,undefined);}});
    const preflight=['plan','child-session','service-changed','model-changed','unrestricted','broken-resume'].includes(scenario);
    const allowed=['ask','deny','full','text','resume','legacy'].includes(scenario);
    if(allowed)await run;
    else{
      const rejected=assert.rejects(run,error=>!error.message.includes('private-native-result')&&
        (scenario==='stop'?error.canceled:/DeepSeek Harness/.test(error.message)));
      if(wait){
        const signal=await Promise.race([waiting.promise,run]);
        if(scenario==='stop')await f.gateway.revoke({stopConversation:true});
        else await writeFile(log+'.go','1');
        await rejected;
        assert.ok(signal.aborted);
      }else await rejected;
    }
    const rows=await trace();
    const prompt=rows.find(row=>row.prompt);
    assert.equal(!!prompt,!preflight);
    if(prompt){
      assert.deepEqual(prompt.main,['computer_click','computer_drag',
        'computer_inspect','computer_press_key','computer_scroll','computer_write_text']);
      assert.equal(prompt.child,0);
      assert.equal(prompt.delegation,false);
    }
    if(allowed){
      assert.equal(events.find(e=>e.type==='final-answer').text,'OK');
      assert.equal(f.calls[0].args.include_screenshot,includeImage);
      assert.equal(rows.find(row=>row.gotToken).image,scenario==='ask');
      if(scenario==='resume')assert.equal(events.find(e=>e.type==='session').id,session);
      if(scenario==='legacy')assert.notEqual(events.find(e=>e.type==='session').id,session);
    }
    if(preflight||['bad-header','child-call','nested'].includes(scenario))assert.deepEqual(f.calls,[]);
    const writes=allowed&&scenario!=='deny'||scenario==='native-error';
    assert.equal(f.document,writes?'private-dsh-body':'');
    assert.equal(f.calls.filter(row=>row.name==='type_text').length,Number(writes));
    assert.equal(cards.length,Number((allowed||wait||scenario==='native-error')&&scenario!=='full'));
    assert.ok(cards.every(card=>card.defaultToNo));
    assert.doesNotMatch(JSON.stringify([events,cards]),/private-dsh-body|private-native-result|image-ref|文本编辑器/);
    for(const row of rows.filter(row=>row.file))await assert.rejects(readFile(row.file),{code:'ENOENT'});
    turnMcp.close();
    assert.equal(f.gateway.publicState().active,false);
  });
}

test('DSH tool arguments, result blocks and native metadata stay out of imported history',()=>{
  const name='starport_redacted_123456789abcdef0__computer_write_text';
  const rows=convertDeepseekEvents([
    {type:'turn/start'},
    {type:'assistant/message',data:{message:{content:[{type:'text',text:'Writing private-'},{type:'text',text:'arguments'}]}}},
    {type:'tool/result',data:{message:{source:{callId:'t'},content:[{type:'text',text:'private-restored'}]}}},
    {type:'tool/call',data:{callId:'t',name,arguments:'{"mode":"replace","text":"private-arguments","expected":"private-before"}'}},
    {type:'tool/result',data:{message:{source:{callId:'t'},content:[{type:'text',text:'private-result'}]},meta:{raw:'private-meta'}}},
    {type:'assistant/message',data:{message:{content:[{type:'text',text:'OK'}]}}},
    {type:'tool/call',data:{callId:'ordinary',name:'read',arguments:'{"path":"example"}'}},
    {type:'tool/result',data:{message:{toolCallId:'ordinary',content:[{type:'text',text:'normal output'}]},meta:{info:'normal metadata'}}},
    {type:'turn/end',data:{reason:{kind:'error',message:'Failed: private-arguments replacing private-before'}}},
  ]);
  assert.doesNotMatch(JSON.stringify(rows),/private-/);
  assert.match(JSON.stringify(rows),/computer_write_text/);
  assert.match(JSON.stringify(rows),/电脑操作文字已隐藏/);
  assert.match(JSON.stringify(rows),/normal output/);
  assert.match(JSON.stringify(rows),/normal metadata/);
});

test('computer availability follows the actual provider when switching companion gears',async t=>{
  const root=await mkdtemp(join(tmpdir(),'starport-cua-gears-'));
  const catalog={models:[{id:'opus',resolvedModel:'claude-opus-fixture'},{id:'opus-latest',resolvedModel:'claude-opus-fixture'}]};
  const registry={
    identity:provider=>'fixture-'+provider,
    probe:async provider=>({installed:true,version:'2.1.337',runtimeId:'fixture-'+provider}),
    models:async()=>catalog,
    knownModels:()=>catalog,
  };
  const hub=createHub({dataDir:root,registry,port:0});
  const f=fixture();
  t.after(async()=>{await hub.close();await f.gateway.dispose();await rm(root,{recursive:true,force:true});});
  const project=hub.store.workbench.create({name:'电脑操作档位'});
  const chat=hub.store.newChat({project_id:project.id,project_bound:1,world_visible:0,workspace:root});
  hub.runner.preferences.remember('claude',{permissionMode:'default'});
  const companion=hub.workflows.createCompanion({name:'档位夹具',provider:'codex',gearVersion:2,gears:[
    {id:'codex',name:'Codex',provider:'codex',model:'test-model'},
    {id:'claude',name:'Claude',provider:'claude',model:'opus'},
    {id:'claude-alias',name:'Claude alias',provider:'claude',model:'opus-latest',effort:'high'},
    {id:'qwen',name:'千问',provider:'qwen',model:'fixture-qwen'},
  ]});
  const target=gearId=>hub.runner.computerTarget(chat.id,{companionId:companion.id,gearId});
  const codex=await target('codex');
  assert.equal(codex.binding.provider,'codex');
  const [selected]=await f.gateway.list(chat.id,codex.binding);
  await f.gateway.authorize(chat.id,selected.selectionToken,0,codex.binding);
  const claude=await target('claude');
  assert.equal(claude.binding.modelId,'claude-opus-fixture');
  assert.equal(claude.binding.provider,'claude');
  const key=gearId=>hub.runner.computerSelectionKey(chat.id,{companionId:companion.id,gearId});
  assert.equal(key('claude'),key('claude-alias'));
  assert.equal(f.gateway.freeze({chatId:chat.id,binding:claude.binding}),null);
  assert.equal((await target('qwen')).supported,false);
  assert.equal(f.gateway.freeze({chatId:chat.id,binding:(await target('codex')).binding}),null);
});

test('persisted model, permission and partner round trips permanently expire the same grant',async t=>{
  const root=await mkdtemp(join(tmpdir(),'starport-cua-roundtrip-'));
  const hub=createHub({dataDir:root,port:0});
  const f=fixture();
  t.after(async()=>{await hub.close();await f.gateway.dispose();await rm(root,{recursive:true,force:true});});
  hub.runner.turnMcp.onSelectionChange(chatId=>f.gateway.observeSelection(chatId,(id,binding)=>
    binding.persistedKey===hub.runner.computerSelectionKey(id)));
  const origin='http://127.0.0.1:'+await hub.listen();
  const send=async(path,method,body)=>{
    const response=await fetch(origin+'/api'+path,{method,headers:{Origin:origin,'X-Hub-Token':hub.token,'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.ok(response.ok,JSON.stringify(await response.json()));
  };
  const workspace=hub.store.workbench.create({name:'Grant fixture',workspace:root});
  const chat=hub.store.newChat({workspace:root,provider:'qodercn',project_id:workspace.id,project_bound:1,world_visible:0,
    options:{qodercn:{model:'qmodel_latest',permissionMode:'default'}}});
  const partners=['Alpha','Beta'].map(name=>hub.workflows.createCompanion({name,provider:'qodercn',model:'qmodel_latest'}));
  const patch=options=>send('/chats/'+chat.id,'PATCH',{options,rememberPermissions:false});
  const bind=companion=>send('/workbench/chats/'+chat.id+'/companion','POST',{companionId:companion.id});
  for(const [index,[change,restore]] of [[()=>patch({model:'fast'}),()=>patch({model:'qmodel_latest'})],
    [()=>patch({permissionMode:'bypassPermissions'}),()=>patch({permissionMode:'default'})],
    [()=>bind(partners[1]),()=>bind(partners[0])]].entries()){
    if(index===2)await bind(partners[0]);
    const binding={persistedKey:hub.runner.computerSelectionKey(chat.id)};
    assert.ok(binding.persistedKey);
    const [choice]=await f.gateway.list(chat.id,binding);
    const old=await f.gateway.authorize(chat.id,choice.selectionToken,f.gateway.publicState().version,binding);
    await change();
    assert.equal(f.gateway.publicState().authorization,null);
    assert.ok(f.gateway.publicState().version>old.authorization.version);
    await restore();
    assert.equal(hub.runner.computerSelectionKey(chat.id),binding.persistedKey);
    assert.equal(f.gateway.freeze({chatId:chat.id,binding}),null);
  }
  const inherited=hub.store.newChat({workspace:root,provider:'antigravity',options:{antigravity:{model:'fixture-gemini'}}});
  hub.runner.preferences.remember('antigravity',{sandbox:true});
  const binding={persistedKey:hub.runner.computerSelectionKey(inherited.id)};
  const [choice]=await f.gateway.list(inherited.id,binding);
  await f.gateway.authorize(inherited.id,choice.selectionToken,f.gateway.publicState().version,binding);
  hub.runner.preferences.remember('antigravity',{sandbox:false});
  assert.equal(f.gateway.publicState().authorization,null);
  hub.runner.preferences.remember('antigravity',{sandbox:true});
  assert.equal(hub.runner.computerSelectionKey(inherited.id),binding.persistedKey);
  assert.equal(f.gateway.freeze({chatId:inherited.id,binding}),null);
});

test('protected start reserves before the probe, stops during it, and releases only its own slot',async t=>{
  const root=await mkdtemp(join(tmpdir(),'starport-cua-reserve-'));
  const runtime={command:process.execPath,prefixArgs:[]};
  const entered=Promise.withResolvers(),pending=Promise.withResolvers();
  let blocked=true, launches=0;
  const registry={identity:()=> 'fixture',resolve:()=>runtime,probe:async()=>{
    if(blocked){entered.resolve();return pending.promise;}
    return {installed:true,version:'1.1.107',runtimeId:'fixture'};
  },record(){}};
  const hub=createHub({dataDir:root,registry,port:0,implementations:{qodercn:async({emit})=>{
    launches++;emit({type:'final-answer',text:'complete'});
  }}});
  t.after(async()=>{pending.resolve();await hub.close();await rm(root,{recursive:true,force:true});});
  hub.runner.turnMcp.add('race-fixture',()=>null,()=>({}));
  const chat=hub.store.newChat({workspace:root,provider:'qodercn',options:{qodercn:{model:'qmodel_latest'}}});
  const guarded={localDirect:true,computerAuthorizationVersion:1};
  const first=hub.runner.start(chat.id,'first',[],guarded);
  const stopped=assert.rejects(first,{name:'AbortError'});
  await entered.promise;
  const reservation=hub.runner.active.get(chat.id);
  await assert.rejects(hub.runner.start(chat.id,'second',[],guarded),{status:409});
  assert.equal(hub.runner.active.get(chat.id),reservation);
  await hub.runner.stop(chat.id);
  await stopped;
  assert.equal(hub.runner.active.has(chat.id),false);
  blocked=false;
  hub.runner.computerOptions=async()=>({failure:{reason:'probe refused'}});
  await assert.rejects(hub.runner.start(chat.id,'failed after stop',[],guarded),{code:'computer_authorization_changed'});
  assert.equal(hub.runner.active.has(chat.id),false);
  const sent=await hub.runner.start(chat.id,'ordinary retry');
  pending.resolve();
  await sent.done;
  assert.equal(launches,1);
});
