import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash,randomUUID} from 'node:crypto';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import sharp from 'sharp';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {textView,regions,selectReading} from '../apps/background-agent/local-ocr.mjs';
import {createOperator} from '../apps/background-agent/operator.mjs';
import {createServer} from '../apps/background-agent/server.mjs';
import {assemble} from '../apps/background-agent/assemble.mjs';
import {clientConfig,codexConfig,startPractice} from '../apps/background-agent/main.mjs';
import {practicePage,exercise} from '../apps/background-agent/practice.mjs';
import {modelExercise,localModel} from '../apps/background-agent/practice.ollama.mjs';
import {computerTools} from '../src/computer-use/agent-gateway.mjs';
import {windowsDriver} from '../src/computer-use/maa-driver.mjs';
import {createComputerGateway} from '../src/computer-use/gateway.mjs';
import {createWebTab,withWebTab,extensionPath} from '../src/computer-use/web-tab.mjs';
import {apply} from '../src/plugins/computer-use.mjs';
import {openTurnMcp} from '../src/turn-mcp.mjs';

const signal=()=>new AbortController().signal;
const code=r=>r.structuredContent?.summary.errorCode;
const names=['computer_inspect','computer_click','computer_write_text','computer_scroll','computer_drag','computer_press_key'];
async function eventually(f){
  for(let n=0;n<200;n++){if(f())return f();await delay(5);}
  assert.fail('expected state did not arrive');
}
const nativeFixture=(office='excel')=>{
  const target={pid:12,hwnd:123,created:'stamp',title:'Local private document',
    name:office==='word'?'winword':'excel',klass:office==='word'?'OpusApp':'XLMAIN',
    enabled:true,documentId:'first',x:0,y:0,w:300,h:200,minimized:false};
  const calls=[];
  return {target,calls,
    async native(op){return op==='list'?[{...target}]:{...target};},async warmup(){},async stop(){},async dispose(){},
    async call(op,args,identity,guard,verify){
      await verify();guard();calls.push({op,args});
      if(op==='get_window_state'){
        const id=randomUUID();
        return {structuredContent:{pid:target.pid,window_id:target.hwnd,coordinate_frame:'window',office_key:id,
          elements:[
            {office,role:office==='word'?'Document':'DataItem',enabled:true,label:'Blank',is_password:false,
              element_token:id,actions:['office_write']},
            {role:'Edit',label:'Ribbon search',enabled:true,is_password:false,element_token:'other',actions:['set_value']},
          ]}};
      }
      return {structuredContent:{delivery:{mode:'background'},effect:'confirmed'}};
    },
  };
};
function local(t,{native=nativeFixture(),installed=true,...rest}={}){
  let state;
  const files={async verified(){if(!installed)throw Error('missing');}};
  const app=createOperator({files,native,display:v=>{state=v;},...rest});
  t.after(()=>app.close());
  return {app,native,view:()=>state,ui:(op,options={})=>app.local({op,...options}),
    call:(name,args={},sig=signal())=>app.call('computer_'+name,args,sig)};
}

test('standalone stdio MCP advertises only action tools and cannot grant itself a window',async t=>{
  const {app,ui,view,native}=local(t);
  const [a,b]=InMemoryTransport.createLinkedPair();
  const client=new Client({name:'fixture',version:'1'});
  const server=createServer({call:app.call,connected:app.identify,closed:()=>void app.close()});
  await server.connect(a);await client.connect(b);
  t.after(()=>client.close());
  assert.equal(view().client,'fixture');
  const tools=await client.listTools();
  assert.deepEqual(tools.tools.map(x=>x.name),names);
  const rpc=(name,args={})=>client.callTool({name,arguments:args});
  await ui('init');await ui('list');
  const token=view().choices[0].token;
  assert.equal(code(await rpc('computer_inspect')),'authorization_required');
  for(const name of ['list','use','answer','auto','web-pair','computer_authorize']){
    assert.ok((await rpc(name,{token})).isError);
  }
  assert.equal(native.calls.length,0);
  await ui('use',{token});
  const seen=await rpc('computer_inspect');
  assert.equal(seen.structuredContent.observation.controls[0].editable,true);
  assert.ok(!JSON.stringify(seen).includes('Local private document'));
  assert.ok(!JSON.stringify(seen).includes(token));
  await ui('stop');
  assert.equal(code(await rpc('computer_inspect')),'authorization_required');
});

test('text and structured clients get the same fresh-view and blank-field guidance without leaking arguments',async t=>{
  const {ui,view,call,native}=local(t);
  await ui('init');await ui('policy',{auto:true});await ui('use',{token:view().choices[0].token});
  const first=await call('inspect');
  const obs=first.structuredContent.observation;
  const token=obs.controls[0].token,text='sensitive-example';
  assert.match(obs.writePolicy,/只传 token 和 text/);
  assert.ok(first.content[0].text.includes(obs.writePolicy));
  assert.equal(first.structuredContent.next,undefined);
  assert.equal(obs.editModes,undefined);
  const invalid=await call('write_text',{token,text,mode:'replace'});
  assert.equal(code(invalid),'invalid_write');
  assert.match(invalid.structuredContent.hint,/不传 mode 和 expected/);
  assert.ok(invalid.content[0].text.includes(invalid.structuredContent.hint));
  assert.equal(native.calls.length,1);
  const incomplete=await call('drag',{x:10,y:10,toX:20,toY:20});
  assert.equal(code(incomplete),'invalid_coordinates');
  assert.match(incomplete.structuredContent.hint,/snapshot/);
  assert.ok(incomplete.content[0].text.includes(incomplete.structuredContent.hint));
  assert.equal(native.calls.length,1);
  const ok=await call('write_text',{token,text});
  assert.equal(ok.isError,undefined);
  assert.match(ok.structuredContent.next,/computer_inspect/);
  assert.ok(ok.content[0].text.includes(ok.structuredContent.next));
  const expired=await call('write_text',{token,text});
  assert.equal(code(expired),'snapshot_expired');
  assert.match(expired.structuredContent.hint,/computer_inspect/);
  assert.equal(native.calls.filter(x=>x.op==='office_write').length,1);
  const log=JSON.stringify([invalid,ok,expired]);
  for(const privateValue of [token,text,obs.snapshot])assert.ok(!log.includes(privateValue));
});

test('drag and scroll mistakes give the model specific recovery steps without echoing tokens or dispatching input',async t=>{
  const {ui,view,call,native}=local(t);
  await ui('init');await ui('policy',{auto:true});await ui('use',{token:view().choices[0].token});
  const {snapshot,controls}=(await call('inspect')).structuredContent.observation;
  const token=controls[0].token;
  const mixed=await call('drag',{snapshot,token,x:4,y:6,toX:4,toY:66});
  assert.equal(code(mixed),'invalid_parameters');
  assert.match(mixed.structuredContent.hint,/省略 token 和 value/);
  const zero=await call('scroll',{token,steps:0});
  assert.equal(code(zero),'invalid_parameters');
  assert.match(zero.structuredContent.hint,/1 到 10/);
  const typo='not-a-window-reference';
  const wrong=await call('scroll',{token:typo,steps:-1});
  assert.equal(code(wrong),'invalid_control');
  assert.match(wrong.structuredContent.hint,/computer_inspect.*滚动区域/);
  for(const result of [mixed,zero,wrong]){
    assert.ok(result.content[0].text.includes(result.structuredContent.hint));
    for(const ref of [snapshot,token,typo])assert.ok(!JSON.stringify(result).includes(ref));
  }
  assert.equal(native.calls.length,1);
});

test('an unlabeled native editor gets a center in returned image pixels without leaking screen coordinates',async t=>{
  const native=nativeFixture();
  Object.assign(native.target,{name:'example',klass:'EditTest',x:-2500,y:600,w:2880,h:1600});
  const data=await sharp({create:{width:2880,height:1600,channels:3,background:'#f2f8f7'}})
    .composite([{input:{create:{width:640,height:120,channels:3,background:'#223344'}},left:20,top:30}]).png().toBuffer();
  native.call=async()=>({content:[{type:'image',mimeType:'image/png',data:data.toString('base64')}],structuredContent:{
    pid:native.target.pid,window_id:native.target.hwnd,client_only:true,screenshot_width:2880,screenshot_height:1600,
    window_bounds:{x:-2500,y:600,width:2880,height:1600},coordinate_frame:'window',
    elements:[100,500].map((y,i)=>({role:'Edit',is_password:false,element_token:'field'+i,enabled:true,label:'',
      actions:['set_value'],frame:{x:-2300,y:600+y,w:400,h:80}})),
  }});
  const {ui,view,call}=local(t,{native});
  await ui('init');await ui('list');await ui('use',{token:view().choices[0].token});
  const {observation}= (await call('inspect')).structuredContent;
  assert.equal(observation.image.width,1440);
  assert.deepEqual(observation.controls.map(x=>x.point),[[200,70],[200,270]]);
  assert.doesNotMatch(JSON.stringify(observation),/-2500|-2300/);
});

test('a local decision is bound to exactly one request, expires and cannot outlive emergency stop',async t=>{
  const {ui,view,call,native}=local(t,{approvalMs:900});
  await ui('init');await ui('list');await ui('use',{token:view().choices[0].token});
  const {controls}=(await call('inspect')).structuredContent.observation;
  assert.deepEqual(controls.map(v=>v.editable),[true,false]);
  const args={token:controls[0].token,text:'hello'};
  const deny=call('write_text',args);
  const id=view().confirmation.id;
  await ui('answer',{id:'other',allow:true});
  assert.equal(view().confirmation.id,id);
  assert.equal(code(await call('inspect')),'computer_busy');
  await ui('answer',{id,allow:false});
  assert.equal(code(await deny),'approval_required');
  const accepted=call('write_text',args);
  await ui('answer',{id,allow:true});
  assert.notEqual(view().confirmation.id,id);
  await ui('answer',{id:view().confirmation.id,allow:true});
  assert.equal((await accepted).structuredContent.summary.characters,5);
  assert.equal(native.calls.at(-1).op,'office_write');
  const pending=call('write_text',args);
  await ui('stop');
  assert.equal(code(await pending),'authorization_revoked');
  assert.equal(native.calls.filter(v=>v.op==='office_write').length,1);
  assert.equal(view().auto,false);
  assert.equal(view().confirmation,null);
  await ui('list');await ui('use',{token:view().choices[0].token});
  await call('inspect');
  assert.equal(code(await call('click',{token:'bad'})),'approval_required');
});

test('Office dispatch requires a current view, rejects Excel expressions and hides unrelated editors',async t=>{
  const {ui,view,call,native}=local(t);
  await ui('init');await ui('policy',{auto:true});await ui('use',{token:view().choices[0].token});
  const inspect=async()=>(await call('inspect')).structuredContent.observation.controls;
  const prior=await inspect(),next=await inspect();
  assert.equal(code(await call('write_text',{token:prior[0].token,text:'stale'})),'invalid_write');
  assert.equal(code(await call('write_text',{token:next[1].token,text:'wrong'})),'invalid_write');
  for(const text of ['=2+3',' @SUM','\u200b+08','\t-1']){
    assert.equal(code(await call('write_text',{token:(await inspect())[0].token,text})),'invalid_write');
  }
  assert.ok(!native.calls.some(v=>v.op==='office_write'));
  const item=(await inspect())[0];
  const reply=await call('write_text',{token:item.token,text:'0012\n文字'});
  assert.equal(reply.structuredContent.summary.characters,7);
  const last=native.calls.at(-1);
  assert.equal(last.op,'office_write');
  assert.equal(last.args.officeKey,last.args.element_token);
  assert.notEqual(last.args.officeKey,item.token);
  assert.equal(code(await call('write_text',{token:item.token,text:'repeat'})),'snapshot_expired');
  const nextCell=(await inspect())[0];
  native.target.documentId='replacement';
  assert.equal(code(await call('write_text',{token:nextCell.token,text:'new'})),'window_changed');
  assert.equal(view().granted,false);
  assert.equal(native.calls.filter(v=>v.op==='office_write').length,1);
});

test('local OCR requires a separate local grant and never expands the controls-only contract',async t=>{
  assert.throws(()=>createOperator({controlsOnly:true,localOCR:true}),/mode/);
  assert.throws(()=>createOperator({practiceOrigin:'http://localhost:3030',localOCR:true}),/mode/);
  assert.throws(()=>clientConfig({controlsOnly:true,localOCR:true}),/mode/);
  assert.throws(()=>createServer({controlsOnly:true,localOCR:true}),/mode/);
  assert.match(codexConfig({localOCR:true}),/"--local-ocr"/);
  assert.doesNotMatch(codexConfig({controlsOnly:true}),/ocr/i);
  const {app,view,call,native,ui}=local(t,{localOCR:true});
  await ui('init');await ui('list');
  assert.equal(view().localOCR,true);
  const token=view().choices[0].token;
  for(const allowOCR of [undefined,false,1,'yes']){
    await ui('use',{token,allowOCR,allowRead:true});
    assert.equal(view().granted,false);
    assert.equal(code(await call('inspect',{allowOCR:true})),'authorization_required');
  }
  assert.equal(native.calls.length,0);
  await ui('use',{token,allowOCR:true});
  assert.equal(view().granted,true);
  assert.equal(view().allowRead,false);
  assert.equal(view().allowEdit,false);
  const first=await call('inspect',{view:'controls'});
  assert.equal(first.structuredContent.observation.ocr.status,'controls_only');
  assert.equal(native.calls.at(-1).args.include_screenshot,false);
  const other=await call('inspect');
  assert.equal(other.structuredContent.observation.ocr.status,'no_image');
  assert.equal(other.structuredContent.observation.image,null);
  assert.equal(other.content.length,1);
  await ui('stop');assert.equal(code(await call('inspect')),'authorization_required');
  await app.close();
});

test('labels map from the deskewed, twofold raster without merging neighboring buttons',()=>{
  const raw={language:'zh-Hans-CN',angle:0,rows:[
    [['保',22,20,21,20],['存',44,20,21,20],['取消',130,22,44,20]],
    [['New',10,80,36,20],['note',51,80,42,20]],
  ]};
  const v=regions(raw,300,160,true);
  assert.deepEqual(v.areas,[{text:'保存',point:[21,15]},{text:'取消',point:[76,16]},{text:'New note',point:[25,45]}]);
  assert.deepEqual(regions(raw,300,160,false).areas[0],{text:'保存'});
  const tilted={language:'en-US',angle:-2.4,rows:[[['START',998,256,140,42]]]};
  assert.deepEqual(regions(tilted,758,464,true).areas[0].point,[529,132]);
  assert.equal(regions({...tilted,angle:20},758,464,true).areas[0].point,undefined);
  assert.throws(()=>regions({...tilted,angle:NaN},758,464,true));
  for(const invalid of [[-1,0,1,1],[300,0,1,1],[0,0,1,201],[0,0,null,10],[0,0,NaN,10]]){
    assert.throws(()=>regions({...raw,rows:[[['x',...invalid]]]},150,100,true));
  }
  const many=regions({...raw,rows:Array(70).fill([['a'.repeat(60),1,1,15,5]])},150,100,true);
  assert.equal(many.truncated,true);assert.equal(many.areas.length,30);
});

test('OCR is text-only on success, denied views, encoder failure, unavailable engines and cancellation',async()=>{
  const data='original-frame-body';
  const fixture=(values={})=>({
    content:[{type:'text',text:'prior'},{type:'image',mimeType:'image/jpeg',data}],
    structuredContent:{observation:{controls:[],canvas:true,image:{width:100,height:50},snapshot:'xyz',...values}},
  });
  let scans=0;
  const read=async()=>{scans++;return {language:'en-US',angle:null,rows:[[['label',11,20,60,30]]]};};
  for(const [props,status] of [[{controlsOnly:true},'controls_only'],[{image:null},'no_image'],
    [{image:{width:2000,height:100}},'unavailable'],[{image:{width:1,height:-1}},'unavailable']]){
    const r=await textView(fixture(props),signal(),read);
    assert.equal(r.structuredContent.observation.ocr.status,status);
    assert(!JSON.stringify(r).includes(data));
  }
  assert.equal(scans,0);
  for(const [scan,status] of [[read,'ok'],[async()=>{throw Error('Private');},'unavailable'],[async()=>({}),'unavailable']]){
    const r=await textView(fixture(),signal(),scan);
    const o=r.structuredContent.observation;
    assert.deepEqual(r.content.map(x=>x.type),['text']);
    assert.equal(o.image,null);assert.equal(o.ocr.status,status);
    assert.deepEqual(JSON.parse(r.content[0].text.split('\n')[1]),o);
    assert.doesNotMatch(JSON.stringify(r),/original-frame-body|Private|prior/);
    if(status==='ok')assert.deepEqual(o.ocr.areas,[{text:'label',point:[20,17]}]);
  }
  const uia=await textView(fixture({controlActionsOnly:true}),signal(),read);
  assert.equal(uia.structuredContent.observation.ocr.areas[0].point,undefined);
  const aborted=new AbortController();
  await assert.rejects(textView(fixture(),aborted.signal,async()=>{aborted.abort();return read();}),{name:'AbortError'});
  await assert.rejects(textView(fixture(),aborted.signal,read),{name:'AbortError'});
});

test('sparse OCR uses the complete strip layout or keeps the full-page reading',()=>{
  const layout={width:300,height:100,mapped:[
    {left:10,top:25,width:50,height:24,sx:20,sy:25,sw:100,sh:50},
    {left:150,top:95,width:50,height:24,sx:180,sy:25,sw:100,sh:50},
  ]};
  const page={language:'en-US',rows:[[['Save',38,60,60,24]]]};
  const strip={language:'en-US',angle:0,rows:[[['Save',30,35,80,30],['Apply',190,35,80,30]]]};
  const read=(change={},first=page)=>selectReading(first,{...strip,...change},layout,300,160);
  assert.deepEqual(regions(read(),300,160,true).areas,[
    {text:'Save',point:[35,37]},{text:'Apply',point:[175,107]},
  ]);
  for(const diff of [
    {angle:90},{truncated:true},{rows:[]},{rows:[[strip.rows[0][1]]]},
    {rows:[[...strip.rows[0],['between',130,40,16,20]]]},
    {rows:[[['left',2,35,74,30],strip.rows[0][1]]]},
    {rows:[[strip.rows[0][0],['right',180,3,60,12]]]},
  ])assert.equal(read(diff),page);
  const outside={...page,rows:[[['outside',20,200,60,35]]]};
  assert.equal(read({},outside),outside);
  assert.equal(read({},{...page,truncated:true}).truncated,true);
  assert.equal(selectReading(page,strip,undefined,300,160),page);
  assert.equal(selectReading(page,undefined,layout,300,160),page);
});

test('revocation while OCR is running drops all previously recognized labels',async()=>{
  const controller=new AbortController(),pending=Promise.withResolvers();
  const result={content:[{type:'image',mimeType:'image/jpeg',data:'secret-frame'}],
    structuredContent:{observation:{controls:[],snapshot:'x',image:{width:100,height:40}}}};
  const attempt=textView(result,controller.signal,()=>pending.promise);
  controller.abort();
  pending.resolve({language:'en-US',rows:[[['private',12,10,36,15]]]});
  await assert.rejects(attempt,{name:'AbortError'});
});

test('OCR server rejects a result that would forward a raw image',async t=>{
  const [a,b]=InMemoryTransport.createLinkedPair();
  const client=new Client({name:'text-client',version:'1'});
  const server=createServer({localOCR:true,call:async()=>({content:[{type:'image',mimeType:'image/jpeg',data:'secret-frame'}]})});
  await server.connect(a);await client.connect(b);
  t.after(()=>client.close());
  const list=(await client.listTools()).tools;
  assert.deepEqual(list.map(t=>t.name),names);
  assert.match(list[0].description,/ocr\.areas/);
  const r=await client.callTool({name:'computer_inspect',arguments:{}});
  assert.equal(r.isError,true);assert.doesNotMatch(JSON.stringify(r),/secret-frame/);
});

const ext='a'.repeat(32);
function extension(pair){
  const [port,code]=pair.split('.');
  const post=async(path,body={},token,headers={})=>{
    const response=await fetch('http://127.0.0.1:'+port+path,{method:'POST',headers:{
      'Content-Type':'application/json','X-Background-Extension':ext,Origin:'chrome-extension://'+ext,
      ...(token?{Authorization:'Bearer '+token}:{}),...headers},body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
    return {status:response.status,...await response.json()};
  };
  const payload={origin:'https://example.org',family:'Edge',code};
  return {post,payload,async connect(){
    const result=await post('/pair',payload);
    assert.equal(result.status,200);
    return (path,data)=>post(path,data,result.token);
  }};
}
test('the browser bridge rejects page origins, replay, foreign conversations and unknown result IDs',async t=>{
  const web=createWebTab();t.after(()=>web.close());
  const binding={selectionKey:'A'};
  const owner={chatId:'first',...binding};
  const {code:pass}=await web.pair(owner);
  assert.ok(!JSON.stringify(web.state()).includes(pass));
  const {post,payload,connect}=extension(pass);
  assert.equal((await post('/pair',payload,null,{Origin:'https://example.org'})).status,403);
  assert.equal((await post('/pair',payload,null,{'X-Background-Extension':'b'.repeat(32)})).status,403);
  assert.equal((await post('/pair',{...payload,origin:'https://example.org/path'})).status,403);
  assert.equal((await post('/pair',{...payload,code:'bad'})).status,403);
  const request=await connect();
  assert.equal((await post('/pair',payload)).status,403);
  assert.equal((await post('/poll',{},'bad')).status,403);
  assert.equal((await request('/check',{id:'made-up'})).status,403);
  assert.equal((await request('/submit',{op:'click'})).status,403);
  const driver=withWebTab(nativeFixture(),web,{installed:()=>false});
  assert.deepEqual(await driver.list('second',binding),[]);
  assert.deepEqual(await driver.list('first',{selectionKey:'B'}),[]);
  assert.equal((await driver.list('first',binding))[0].title,payload.origin);
  assert.throws(()=>driver.onAuthorize(web.target(),'second',binding),/selection_expired/);
  await assert.rejects(web.execute(web.target(),{op:'inspect'},()=>{},signal()),/web_disconnected/);
  driver.onAuthorize(web.target(),'first',binding);
  const task=web.execute(web.target(),{op:'inspect'},()=>{},signal());
  const {id}=await request('/poll');
  assert.equal((await request('/result',{id:'bad',ok:true})).status,403);
  assert.equal((await request('/check',{id})).allowed,true);
  assert.equal((await request('/result',{id,ok:true,result:{done:true}})).status,200);
  assert.deepEqual(await task,{done:true});
  assert.equal((await request('/result',{id,ok:true})).status,403);
});

test('a web-only session needs no desktop runtime and binds every operation to the paired snapshot',async t=>{
  const {ui,view,call,native}=local(t,{installed:false});
  await ui('init');await ui('pair');
  const pass=view().code;
  const request=await extension(pass).connect();
  await eventually(()=>view().choices.length);
  assert.ok(!view().code);
  assert.equal(code(await call('inspect')),'authorization_required');
  await ui('use',{token:view().choices[0].token});
  const key=randomUUID(),snapshot=randomUUID();
  const inspecting=call('inspect');
  const check=await request('/poll');
  assert.deepEqual(check.task,{op:'inspect',image:true});
  const result={snapshot,width:800,height:600,items:[{key,role:'Edit',label:'Input',editable:true,x:100,y:55}]};
  await request('/result',{id:check.id,ok:true,result});
  const current=await inspecting;
  const obs=current.structuredContent.observation;
  assert.deepEqual(obs.layout,{width:800,height:600});
  assert.deepEqual(obs.controls[0].point,[100,55]);
  assert.notEqual(obs.snapshot,snapshot);
  assert.ok(!JSON.stringify(obs).includes(key));
  assert.equal(obs.image,null);
  const write=call('write_text',{token:obs.controls[0].token,text:'test'});
  await ui('answer',{id:view().confirmation.id,allow:true});
  const issued=await request('/poll');
  assert.deepEqual(issued.task,{op:'set_value',key,snapshot,value:'test'});
  await request('/result',{id:issued.id,ok:true,result:{confirmed:false}});
  assert.equal(code(await write),'write_unverified');
  const next=call('inspect');
  const pending=await request('/poll');
  await ui('stop');
  assert.ok((await next).isError);
  await assert.rejects(request('/result',{id:pending.id,ok:true,result}));
  assert.equal(native.calls.length,0);
  assert.equal(view().granted,false);
});

test('pairing expires and an extension losing its session withdraws authorization',async t=>{
  const web=createWebTab({pairMs:20,lifeMs:100});
  t.after(()=>web.close());
  const pair=await web.pair({chatId:'test'});
  await eventually(()=>!web.state().connecting);
  await assert.rejects(extension(pair.code).connect());
  const {ui,view,call}=local(t,{installed:false});
  await ui('init');await ui('pair');
  const request=await extension(view().code).connect();
  await eventually(()=>view().choices.length);
  await ui('use',{token:view().choices[0].token});
  assert.ok(view().granted);
  const reading=call('inspect');
  assert.ok((await request('/poll')).id);
  await request('/leave').catch(()=>{});
  await eventually(()=>!view().granted);
  const dropped=await reading;
  assert.equal(code(dropped),'web_disconnected');
  assert.match(dropped.content[0].text,/请勿重试/);
  assert.equal(code(await call('inspect')),'authorization_required');
});

test('a navigation-triggered disconnect cancels work and sends only a non-retryable MCP error',async t=>{
  let close,called=0,cancelled=false;
  const endpoint=await openTurnMcp('test',{transport:'headers',computer:true,tools:[],
    bindTransport(fn){close=fn;},
    async call(_name,_args,signal){
      called++;close('target-disconnected');cancelled=signal.aborted;
      return {content:[{type:'text',text:'private response'}]};
    },
  },signal());
  t.after(()=>endpoint.close());
  const invoke=()=>fetch(endpoint.url,{method:'POST',headers:{'Content-Type':'application/json',
    Accept:'application/json, text/event-stream',Authorization:endpoint.http.headers[0].value},
    body:JSON.stringify({jsonrpc:'2.0',method:'tools/call',id:1,params:{name:'computer_click',arguments:{}}}),
    signal:AbortSignal.timeout(4000)});
  const response=await invoke();
  assert.equal(response.status,200);
  const {result}=await response.json();
  assert.ok(result.isError&&cancelled);
  assert.equal(code(result),'web_disconnected');
  assert.match(result.content[0].text,/请勿重试/);
  assert.doesNotMatch(JSON.stringify(result),/private response/);
  assert.ok(await invoke().then(r=>!r.ok,()=>true));
  assert.equal(called,1);
});

test('the unpacked extension only declares loopback access and has no externally callable entry',async()=>{
  const manifest=JSON.parse(await readFile(join(extensionPath,'manifest.json'),'utf8'));
  assert.deepEqual(manifest.host_permissions,['http://127.0.0.1/*']);
  assert.deepEqual(manifest.permissions,['activeTab','scripting','webNavigation','debugger','tabCapture','offscreen']);
  assert.ok(!manifest.content_scripts&&!manifest.externally_connectable&&!manifest.web_accessible_resources);
});

test('a refused edit keeps the worker only after the supervisor confirms recovery',async t=>{
  const root=await mkdtemp(join(tmpdir(),'background-office-recovery-'));
  const identity={hwnd:33,pid:44};
  let opens=0,closes=0,recover=true,refusal;
  const events=[];
  const driver=windowsDriver(root,{verified:async()=>process.execPath},{openPipe(_command,args){
    const worker=args.includes('-Worker');
    if(worker)opens++;
    const done=Promise.withResolvers();
    return {child:{pid:42},exit:done.promise,close(){if(worker)closes++;done.resolve();},
      async request({command,lease}){
        events.push([command,lease]);
        if(command==='load')return 'v6.0.0';
        if(command==='execute'){
          if(refusal)throw Object.assign(new Error(refusal),{code:refusal});
          return 'received';
        }
        if(command==='restore'){
          const status=recover;
          recover=true;
          return status;
        }
      }};
  }});
  t.after(async()=>{await driver.dispose();await rm(root,{recursive:true,force:true});});
  const call=kind=>driver.call(kind,{},identity,()=>{},async()=>identity);
  for(const code of ['office_view_changed','nonempty_document']){
    refusal=code;
    await assert.rejects(call('office_write'),{code});
    const cycle=events.slice(-3);
    assert.deepEqual(cycle.map(x=>x[0]),['arm','execute','restore']);
    assert.ok(cycle[0][1]&&cycle.every(x=>x[1]===cycle[0][1]));
    refusal=null;
    assert.equal(await call('get_window_state'),'received');
    assert.equal(opens,1);assert.equal(closes,0);
  }
  refusal='choice_changed';
  await assert.rejects(driver.call('click',{optionIndex:0},identity,()=>{},async()=>identity),{code:'invalid_control'});
  assert.deepEqual(events.slice(-3).map(x=>x[0]),['arm','execute','restore']);
  refusal=null;
  assert.equal(await call('get_window_state'),'received');
  assert.equal(opens,1);assert.equal(closes,0);
  refusal='nonempty_document';recover=false;
  await assert.rejects(call('office_write'),{code:'restore_unconfirmed'});
  assert.equal(closes,1);
  refusal='process_timeout';
  await assert.rejects(call('get_window_state'),{code:'process_timeout'});
  assert.equal(opens,2);assert.equal(closes,2);
  refusal='invalid_control';
  await assert.rejects(driver.call('click',{optionIndex:0},identity,()=>{},async()=>identity),{code:'invalid_control'});
  assert.equal(opens,3);assert.equal(closes,3);
  refusal='choice_changed';
  await assert.rejects(call('get_window_state'),{code:'choice_changed'});
  assert.equal(opens,4);assert.equal(closes,4);
});

test('standalone source export contains the engine, browser and operator without StarPort services',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'background-package-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const root=assemble(join(folder,'source'));
  const json=async path=>JSON.parse(await readFile(join(root,path),'utf8'));
  const lock=await json('package-lock.json');
  assert.equal(lock.version,'0.3.0');
  const skill=await readFile(join(root,'skills/windows-background/SKILL.md'),'utf8');
  for(const name of names)assert.ok(skill.includes(name));
  assert.match(await readFile(join(root,'skills/windows-background/agents/openai.yaml'),'utf8'),/\$windows-background/);
  assert.match(await readFile(join(root,'src/computer-use/uia-actions.cs'),'utf8'),/SetAutoSetFocus\(0\)/);
  assert.match(await readFile(join(root,'show-config.cmd'),'utf8'),/--config/);
  assert.match(await readFile(join(root,'show-controls.cmd'),'utf8'),/--config --controls-only/);
  assert.equal(clientConfig({controlsOnly:true}).mcpServers['windows-background'].args.at(-1),'--controls-only');
  assert.match(codexConfig({controlsOnly:true}),/--controls-only/);
  assert.match(await readFile(join(root,'show-codex.cmd'),'utf8'),/--config-codex/);
  assert.match(await readFile(join(root,'start-demo.cmd'),'utf8'),/practice\.mjs/);
  assert.doesNotMatch(await readFile(join(root,'start-demo.cmd'),'utf8'),/--ollama/);
  assert.match(await readFile(join(root,'ollama-demo.cmd'),'utf8'),/--ollama qwen3\.5:4b/);
  assert.match(await readFile(join(root,'apps/background-agent/practice.ollama.mjs'),'utf8'),/modelExercise/);
  assert.match(await readFile(join(root,'practice-page.cmd'),'utf8'),/--page-only/);
  assert.match(await readFile(join(root,'apps/background-agent/practice.html'),'utf8'),/__PRACTICE_ID__/);
  const [table,exe,args,startup,timeout]=codexConfig().trim().split('\n');
  assert.equal(table,'[mcp_servers.windows-background]');
  assert.deepEqual({command:JSON.parse(exe.slice(10)),args:JSON.parse(args.slice(7))},
    clientConfig().mcpServers['windows-background']);
  assert.equal(startup,'startup_timeout_sec = 35');
  assert.equal(timeout,'tool_timeout_sec = 60');
  assert.deepEqual(Object.keys((await json('package.json')).dependencies),['@modelcontextprotocol/sdk','sharp']);
  assert.ok(lock.packages['node_modules/sharp'].integrity);
  assert.ok(!lock.packages['node_modules/electron']);
  for(const file of ['agent-gateway.mjs','maa-runtime.mjs','maa-driver.mjs','web-tab.mjs']){
    const source=await readFile(join(root,'src/computer-use',file),'utf8');
    assert.doesNotMatch(source,/capabilities\.mjs|src\/plugins|src\/server/);
  }
});

test('only a provider-confirmed Chromium edit permits the CSS change on its independent reread',async t=>{
  for(const [provider,effect,confirm] of [['Chrome','confirmed',true],['Chrome','sent',false],['WPF','confirmed',false]]){
    const native=nativeFixture(),calls=[];
    Object.assign(native.target,{name:'example',klass:'Window',minimized:true});
    let value='';
    native.call=async(op,args,identity,guard,verify)=>{
      await verify();guard();
      calls.push([op,!!args.confirmField]);
      if(op==='get_window_state')return {readback:value,structuredContent:{pid:12,window_id:123,coordinate_frame:'window',
        elements:[{role:'Edit',provider,enabled:true,element_token:'u2:private-binding',is_password:false,actions:['set_value']}]}};
      assert.equal(op,'set_value');
      value=args.value;
      return {structuredContent:{delivery:{mode:'background'},effect}};
    };
    const {ui,view,call}=local(t,{native,controlsOnly:true});
    await ui('init');await ui('policy',{auto:true});
    await ui('use',{token:view().choices[0].token});
    const token=(await call('inspect')).structuredContent.observation.controls[0].token;
    const result=await call('write_text',{token,text:'private input'});
    assert.equal(code(result),undefined);
    assert.doesNotMatch(JSON.stringify(result),/private/);
    assert.deepEqual(calls,[['get_window_state',false],['get_window_state',false],['set_value',false],['get_window_state',confirm]]);
  }
});

test('model practice only accepts installed local weights with tools, never a remote alias or model fallback',async()=>{
  const name='fixture:4b',details={format:'gguf'},row={name,model:name,details,size:9000000};
  const info={details,model_info:{'general.parameter_count':1234},capabilities:['tools','thinking']};
  const replies={tags:{models:[row]},show:info,chat:{model:name,done:true,message:{tool_calls:[]}}},requests=[];
  const make=(data={},id=name)=>localModel(id,signal(),async(path,body)=>{
    requests.push({path,body});return {...replies,...data}[path];
  });
  for(const id of ['fixture:cloud','cloud/a:4b','http://example.com','../x:4b'])await assert.rejects(make({},id));
  assert.deepEqual(requests,[]);
  for(const modify of [{tags:{models:[]}},{tags:{models:[{...row,remote_host:'remote'}]}},
    {show:{...info,remote_model:'other'}},{show:{...info,capabilities:['completion']}},{show:{details,capabilities:['tools']}}]){
    await assert.rejects(make(modify));
  }
  assert.ok(requests.every(({path})=>['tags','show'].includes(path)));
  const infer=await make();
  assert.deepEqual(await infer([],[]),[]);
  assert.equal(requests.at(-1).body.model,name);
  assert.equal(requests.at(-1).body.think,false);
  const different=await make({chat:{...replies.chat,model:'other:4b'}});
  await assert.rejects(different([],[]));
});

test('model practice checks the nonce before inference, filters screenshots and never adds a missing action',async()=>{
  const id='abc',label=bits=>'练习-'+id+'-'+bits;
  const result=status=>({structuredContent:{observation:{page:'sandbox',snapshot:'fresh',image:'not-for-inference',
    minimized:true,controls:[{role:'Text',label:status}]}},content:[{type:'image',data:'not-for-inference'}]});
  const tools=computerTools.concat({name:'local_authorize'});
  const silent=()=>{};
  const click={function:{name:'computer_click',arguments:{token:'one'}}},see={function:{name:'computer_inspect',arguments:{}}};
  let asked=false;
  for(const stamp of ['练习-other-000000',label('111111'),label('01xxxx')]){
    await assert.rejects(modelExercise(async()=>result(stamp),id,silent,async()=>{asked=true;},tools));
    assert.equal(asked,false);
  }
  for(const choice of [[click,click],[{function:{name:'local_authorize',arguments:{}}}],[],[click]]){
    const ops=[];
    await assert.rejects(modelExercise(async name=>{ops.push(name);return result(label('000000'));},id,silent,async()=>choice,tools));
    assert.ok(ops.length&&ops.every(op=>op==='computer_inspect'));
  }
  let count=0;
  const choices=[[see],[click],[see]];
  const modes=await modelExercise(async(name,args)=>{
    if(name==='computer_inspect')return result(label(count?'111111':'000000'));
    assert.equal(name,'computer_click');assert.equal(args.token,'one');count++;
    return {structuredContent:{summary:{}}};
  },id,silent,async(messages,offered)=>{
    assert.deepEqual(offered.map(t=>t.function.name),names);
    assert.ok(!JSON.stringify(messages).includes('not-for-inference'));
    return choices.shift();
  },tools);
  assert.deepEqual(modes,['窗口最小化']);
  assert.equal(count,1);
});

test('a broken practice invocation cannot open the regular desktop operator',async()=>{
  for(const port of [undefined,null,5000,'','0','01234','65536','1234@elsewhere','9000/test','5000\n']){
    await assert.rejects(startPractice(port),/Invalid practice port/);
  }
});

test('local practice exposes a single ephemeral page and never offers a different tab or the desktop',async t=>{
  const page=await practicePage();t.after(page.close);
  const url=new URL(page.url);
  assert.match(page.url,/^http:\/\/localhost:\d{4,5}\/[a-f0-9]{28}\/$/);
  const served=await fetch(url);
  assert.equal(served.status,200);
  assert.match(served.headers.get('content-security-policy'),/default-src 'none'/);
  const contents=await served.text();
  assert.ok(contents.includes(page.id)&&!contents.includes('__PRACTICE_ID__'));
  for(const [path,method] of [[url.origin,'GET'],[url,'POST'],[url.href+'bad','GET']]){
    const r=await fetch(path,{method});
    assert.equal(r.status,404);
    assert.equal(await r.text(),'');
  }
  const wrong=local(t,{practiceOrigin:url.origin});
  await wrong.ui('init');await wrong.ui('list');
  assert.ok(wrong.view().practice&&!wrong.view().installed);
  assert.deepEqual(wrong.view().choices,[]);
  await wrong.ui('pair');await extension(wrong.view().code).connect();
  await eventually(()=>wrong.view().connected&&!wrong.view().busy);
  assert.deepEqual(wrong.view().choices,[]);
  assert.equal(code(await wrong.call('inspect')),'authorization_required');
  const {ui,view,call}=local(t,{practiceOrigin:url.origin});
  await ui('init');await ui('pair');
  const ext=extension(view().code);ext.payload.origin=url.origin;ext.payload.protocol=2;
  await ext.connect();
  await eventually(()=>view().choices.length===1);
  await ui('use',{token:view().choices[0].token,allowRead:true,allowEdit:true,allowRestore:true,allowCanvas:true});
  assert.ok(view().ready&&!view().allowRead&&!view().allowEdit&&!view().allowRestore&&!view().allowCanvas);
  await ui('stop');
  assert.equal(code(await call('inspect')),'authorization_required');
});

test('practice refuses an unrelated or incomplete receipt before dispatching another operation',async()=>{
  const dispatch=[];
  const exerciseWith=first=>exercise(async(name,args)=>{
    dispatch.push([name,args]);
    if(name!=='computer_inspect')return {};
    return {structuredContent:{observation:{page:true,snapshot:'frame',controls:[
      {role:'Text',label:'练习-'+first+'-000000'},{role:'Text',label:'草稿标题',token:'untouchable'},
      {role:'Edit',label:'草稿标题',token:'a',editable:true}]}}};
  },'ours',()=>assert.fail('unexpected confirmation'));
  await assert.rejects(exerciseWith('foreign'));
  assert.deepEqual(dispatch.map(x=>x[0]),['computer_inspect']);
  dispatch.length=0;
  await assert.rejects(exerciseWith('ours'));
  assert.deepEqual(dispatch.map(x=>x[0]),['computer_inspect','computer_write_text','computer_inspect']);
  assert.deepEqual(dispatch[1][1],{token:'a',text:'星港 0042'});
});

test('a scope change revokes an active tab, including a request already issued to the browser',async t=>{
  const web=createWebTab(),native=nativeFixture();
  const gateway=createComputerGateway({driver:withWebTab(native,web),changed(){}});
  t.after(()=>gateway.dispose());
  const chatId='owner',binding={selectionKey:'same',approval:'auto',observation:'image'};
  const pair=await web.pair({chatId,selectionKey:binding.selectionKey});
  const request=await extension(pair.code).connect();
  const [choice]=await gateway.list(chatId,binding);
  await gateway.authorize(chatId,choice.selectionToken,gateway.publicState().version,binding);
  const authorization=gateway.freeze({chatId,binding});
  const turn=gateway.prepare({chatId,binding,authorization,signal:signal()});
  const reading=turn.call('computer_inspect',{},signal());
  const pending=await request('/poll');
  assert.ok(pending.id);
  gateway.observeSelection(chatId,()=>false);
  assert.equal(gateway.freeze({chatId,binding}),null);
  assert.equal(web.state().connected,false);
  assert.ok((await reading).isError);
  assert.equal(native.calls.length,0);
});

test('the plugin only pairs locally, sends no secret in events and works without Maa installed',
  {skip:process.platform!=='win32'||process.arch!=='x64'||!!process.env.STARPORT_MAA_DIR},async t=>{
  const root=await mkdtemp(join(tmpdir(),'web-only-plugin-'));
  const events=[],effects=[],routes=new Map();
  const binding={provider:'fixture',modelId:'model',approval:'ask',observation:'image',selectionKey:'key'};
  let prepare,capture;
  apply({
    pluginDataDir:()=>root,broadcast:(type,event)=>events.push({type,event}),beforeDisable(){},
    effect:f=>effects.push(f()),ui:{register(){}},routes:{add:(path,route)=>{routes.set(path,route);}},
    turnMcp:{add:(_name,p,c)=>{prepare=p;capture=c;},onSelectionChange(){}},
    computerTarget:async()=>({binding,supported:true}),computerSelectionKey:()=>binding.selectionKey,
  });
  t.after(async()=>{
    for(const fn of effects.reverse())if(typeof fn==='function')await fn();
    await rm(root,{force:true,recursive:true});
  });
  const chatId='plugin';
  const send=(action,args={},source='local')=>routes.get('/api/computer-use')('POST',async()=>({chatId,action,...args}),{source});
  assert.equal((await send('web-pair',{},'mobile')).status,403);
  const {version,installed}=(await send('state')).data;
  assert.equal(installed,false);
  const pair=(await send('web-pair',{version})).data.webPair;
  assert.ok(pair.code);
  const request=await extension(pair.code).connect();
  const results=(await send('windows')).data;
  assert.equal(results.windows.length,1);
  assert.ok(results.windows[0].web);
  const {selectionToken}=results.windows[0];
  assert.equal(results.windows[0].canvasOption,undefined);
  const auth=(await send('authorize',{selectionToken,version:results.version,allowCanvas:true})).data;
  assert.ok(auth.authorization);
  assert.equal(auth.authorization.allowCanvas,undefined);
  const authorization=capture({chatId,binding,computerAuthorizationVersion:auth.authorization.version});
  const turn=prepare({chatId,binding,authorization,signal:signal(),stop(){}});
  assert.ok(turn?.computer);
  await turn.ready();
  const pending=turn.call('computer_inspect',{},signal());
  const {id}=await request('/poll');
  await request('/result',{id,ok:true,result:{snapshot:randomUUID(),width:800,height:600,items:[]}});
  assert.ok(!(await pending).isError);
  const status=(await send('state')).data;
  for(const v of [status,events]){
    const copy=JSON.stringify(v);
    assert.ok(!copy.includes(pair.code.split('.')[1]));
    assert.ok(!copy.includes(extensionPath));
    assert.ok(!copy.includes(selectionToken));
  }
  const stopped=await routes.get('/api/computer-use/stop')('POST',async()=>({}),{source:'local'});
  assert.ok(!stopped.data.authorization&&!stopped.data.web.connected);
});

test('text-only agents may address a visible Excel range and a slider without receiving pixels',async t=>{
  for(const excel of [true,false]){
    const native=nativeFixture();
    if(!excel)Object.assign(native.target,{name:'demo',klass:'WpfFixture'});
    const invoke=native.call;
    native.call=async(...args)=>{
      const result=await invoke(...args);
      if(args[0]==='get_window_state'){
        const view=result.structuredContent;
        if(excel)view.office_view={kind:'excel',selected:'B2',visible:'A1:E9',
          bounds:{x:0,y:0,w:500,h:330},points:[{x:2,y:2}],cells:[{cell:'B2',text:'not granted'}]};
        else Object.assign(view,{office_key:null,elements:[{role:'Slider',label:'Speed',provider:'WPF',
          element_token:'local',enabled:true,actions:['range'],range:[2,5,80]}]});
      }
      return result;
    };
    const gateway=createComputerGateway({driver:native,changed(){}});
    t.after(()=>gateway.dispose());
    const chatId='controls',binding={selectionKey:'one',approval:'auto',observation:'controls'};
    const [choice]=await gateway.list(chatId,binding);
    await gateway.authorize(chatId,choice.selectionToken,gateway.publicState().version,binding);
    const turn=gateway.prepare({chatId,binding,authorization:gateway.freeze({chatId,binding}),signal:signal(),transport:'headers'});
    const call=(op,args)=>turn.call('computer_'+op,args,signal());
    const see=async()=>(await call('inspect',{})).structuredContent.observation;
    for(const tool of turn.tools)assert.ok(!['x','y','toX','toY','via'].some(k=>k in tool.inputSchema.properties));
    const obs=await see();
    assert.equal(obs.image,null);
    assert.ok(!obs.layout&&!obs.controls.some(c=>c.point));
    assert.equal(code(await call('drag',{snapshot:obs.snapshot??'x',x:1,y:2,toX:3,toY:4})),'invalid_parameters');
    if(excel){
      assert.ok(obs.snapshot);
      assert.deepEqual(obs.officeView,{kind:'excel',selected:'B2',visible:'A1:E9'});
      assert.equal(code(await call('drag',{snapshot:'stale',cell:'A1',toCell:'D5'})),'invalid_reference');
      assert.equal(code(await call('drag',{snapshot:obs.snapshot,cell:'A1',toCell:'D5'})),undefined);
      assert.equal(native.calls.at(-1).args.toCell,'D5');
      const {snapshot}=await see();
      assert.equal(code(await call('click',{snapshot,cell:'C4'})),undefined);
      assert.equal(native.calls.at(-1).args.cell,'C4');
    }else{
      assert.ok(!obs.snapshot);
      const {token}=obs.controls[0];
      assert.equal(code(await call('drag',{token,value:220})),'invalid_control');
      assert.equal(code(await call('drag',{token,value:43})),undefined);
      assert.equal(native.calls.at(-1).args.rangeValue,43);
    }
    assert.ok(native.calls.filter(c=>c.op==='get_window_state').every(c=>c.args.include_screenshot===false));
  }
});
test('control-only web turns ask for no pixels, omit coordinates and refuse point drag',async t=>{
  const web=createWebTab();
  const driver=withWebTab(nativeFixture(),web);
  const gateway=createComputerGateway({driver,changed(){}});
  t.after(()=>gateway.dispose());
  const chatId='controls',binding={selectionKey:'one',approval:'auto',observation:'controls'};
  const request=await extension((await web.pair({chatId,selectionKey:'one'})).code).connect();
  const [choice]=await gateway.list(chatId,binding);
  await gateway.authorize(chatId,choice.selectionToken,gateway.publicState().version,binding);
  const turn=gateway.prepare({chatId,binding,authorization:gateway.freeze({chatId,binding}),signal:signal(),transport:'headers'});
  assert.deepEqual(Object.keys(turn.tools.find(item=>item.name==='computer_drag').inputSchema.properties),['token','value']);
  const reading=turn.call('computer_inspect',{},signal());
  const {task,id}=await request('/poll');
  assert.deepEqual(task,{op:'inspect',image:false});
  const result={snapshot:randomUUID(),width:123,height:87,items:[{key:randomUUID(),role:'Edit',editable:true,x:9,y:8}]};
  await request('/result',{id,ok:true,result});
  const view=(await reading).structuredContent.observation;
  assert.equal(view.image,null);
  assert.ok(!view.snapshot&&!view.layout&&!view.controls[0].point);
  assert.equal(code(await turn.call('computer_click',{snapshot:'fake',x:1,y:1},signal())),'invalid_parameters');
});

test('strict minimized targets stay strict unless the local grant explicitly enables compatibility',async t=>{
  for(const allowRestore of [false,true]){
    const native=nativeFixture();
    native.target.minimized=true;
    const {ui,view,call}=local(t,{native});
    await ui('init');await ui('policy',{auto:true});
    await ui('use',{token:view().choices[0].token,...allowRestore?{allowRestore}:{}});
    assert.equal(code(await call('inspect',{allowRestore:true})),'invalid_parameters');
    const before=(await call('inspect')).structuredContent.observation;
    assert.equal(before.minimized,true);
    assert.equal(before.temporaryRestore,allowRestore);
    for(const cell of ['XFE1','ZZZ1','A1048577','A001','A0','B2:C3','B2\n','ROW()','SO!B2']){
      assert.equal(code(await call('click',{snapshot:before.snapshot,cell})),'invalid_reference');
    }
    assert.equal(code(await call('drag',{snapshot:before.snapshot,cell:'A1',toCell:'XFE1'})),'invalid_reference');
    assert.equal(code(await call('drag',{snapshot:before.snapshot,cell:'A1',toCell:'B3',x:0})),'invalid_reference');
    assert.equal(code(await call('click',{snapshot:before.snapshot,cell:'A1',gesture:'double'})),'invalid_reference');
    assert.equal(native.calls.length,1);
    assert.equal(code(await call('drag',{snapshot:before.snapshot,cell:'A1',toCell:'B3'})),undefined);
    const last=native.calls.at(-1);
    assert.equal(last.op,'drag');assert.ok(last.args.officeKey);
    assert.equal(last.args.cell,'A1');assert.equal(last.args.toCell,'B3');
    assert.equal(code(await call('click',{snapshot:before.snapshot,cell:'A1'})),'snapshot_expired');
    const now=(await call('inspect')).structuredContent.observation;
    assert.equal(code(await call('click',{snapshot:now.snapshot,cell:'XFD1048576'})),undefined);
    assert.ok(native.calls.every(c=>!!c.args.allowRestore===allowRestore));
    await ui('stop');
  }
});

test('Office hints distinguish a complete Word body from a partial or unavailable original',async t=>{
  for(const [allowRead,complete] of [[true,true],[true,false],[false,true]]){
    const native=nativeFixture('word'),original=native.call;
    const text='private body with trailing space ';
    native.call=async (...args)=>{
      const result=await original(...args);
      if(args[0]==='get_window_state')result.structuredContent.office_view={
        kind:'word',excerpt:{start:complete?0:115,complete,text},
      };
      return result;
    };
    const {ui,view,call}=local(t,{native});
    await ui('init');await ui('policy',{auto:true});
    await ui('use',{token:view().choices[0].token,allowRead,allowEdit:true});
    const result=await call('inspect'),obs=result.structuredContent.observation;
    const token=obs.controls[0].token;
    assert.ok(result.content[0].text.includes(JSON.stringify(obs.writePolicy).slice(1,-1)));
    if(allowRead&&complete){
      assert.match(obs.writePolicy,/expected.*append/);
      assert.match(obs.writePolicy,/officeView\.excerpt\.text/);
      assert.equal(obs.officeView.excerpt.text,text);
      assert.doesNotMatch(obs.writePolicy,/空白填写/);
    }else if(allowRead){
      assert.match(obs.writePolicy,/部分正文/);
      assert.doesNotMatch(obs.writePolicy,/append/);
    }else{
      assert.equal(obs.officeView.excerpt,undefined);
      assert.doesNotMatch(JSON.stringify(result),/private body|当前 Word 正文非空/);
    }
    const bad=await call('write_text',{token,mode:'append',text:'private addition'});
    assert.equal(code(bad),'invalid_write');
    assert.match(bad.structuredContent.hint,/expected/);
    assert.doesNotMatch(JSON.stringify([bad,view(),obs.writePolicy]),/private body|private addition/);
    assert.equal(native.calls.length,1);
    await ui('stop');
  }
});

test('Excel directs an agent to cell addresses without giving a synthetic scroll center as the target',async t=>{
  const native=nativeFixture(),original=native.call;
  native.call=async (...args)=>{
    const result=await original(...args);
    if(args[0]==='get_window_state'){
      const state=result.structuredContent;
      Object.assign(state,{office_view:{kind:'excel',visible:'A1:D10',selected:'B2'},client_only:true,
        screenshot_width:300,screenshot_height:200,window_bounds:{x:90,y:40,width:300,height:200}});
      state.elements.push({role:'ScrollViewer',label:'Excel',enabled:true,element_token:'native-scroll',
        frame:{x:90,y:40,w:300,h:200},actions:['scroll']});
    }
    return result;
  };
  const {ui,view,call}=local(t,{native});
  await ui('init');await ui('policy',{auto:true});
  await ui('use',{token:view().choices[0].token});
  const result=await call('inspect'),obs=result.structuredContent.observation;
  assert.match(obs.office,/snapshot,cell,toCell/);
  assert.match(obs.note,/ScrollViewer/);
  assert.ok(result.content[0].text.includes(obs.office));
  assert.ok(obs.layout);
  const scroll=obs.controls.find(c=>c.role==='ScrollViewer');
  assert.ok(scroll.token);assert.equal(scroll.point,undefined);
  const bad=await call('click',{cell:'A1'});
  assert.equal(code(bad),'invalid_reference');
  assert.match(bad.structuredContent.hint,/snapshot,cell/);
  assert.ok(!JSON.stringify(bad).includes(obs.snapshot));
  assert.equal(native.calls.length,1);
});

test('append and replace require local consent, exact text, a fresh control and an independent readback',async t=>{
  const native=nativeFixture();
  Object.assign(native.target,{name:'example',klass:'Window',minimized:true});
  let value='old\r\n秘密',miss=false;
  native.call=async(op,args,identity,guard,verify)=>{
    guard();await verify();native.calls.push({op,args});
    if(op==='get_window_state')return {readback:value,structuredContent:{pid:12,window_id:123,coordinate_frame:'window',
      elements:[{role:'Edit',enabled:true,element_token:'private-id',is_password:false,actions:['set_value']}]}};
    assert.equal(op,'set_value');assert.equal(args.allowEdit,true);
    if(!miss)value=(args.editMode==='append'?value:'')+args.value;
    return {structuredContent:{delivery:{mode:'background'},effect:'confirmed'}};
  };
  const {ui,view,call}=local(t,{native});
  const use=async allowEdit=>{
    await ui('policy',{auto:true});await ui('use',{token:view().choices[0].token,allowEdit});
  };
  await ui('init');await use(false);
  const inspect=async()=>(await call('inspect')).structuredContent.observation;
  let obs=await inspect();
  assert.equal(obs.editModes,undefined);
  const change={mode:'append',expected:'old\n秘密',text:' +新'};
  assert.equal(code(await call('write_text',{token:obs.controls[0].token,...change,allowEdit:true})),'invalid_parameters');
  assert.equal(code(await call('write_text',{token:obs.controls[0].token,...change})),'edit_not_authorized');
  assert.ok(!native.calls.some(c=>c.args.allowEdit));
  await ui('stop');await use(true);
  obs=await inspect();
  assert.deepEqual(obs.editModes,['empty','append','replace','patch']);
  const write=async args=>call('write_text',{token:(await inspect()).controls[0].token,...args});
  assert.equal(code(await write({text:'extra'})),'nonempty_document');
  assert.equal(code(await write({...change,expected:'old\n秘密 '})),'text_changed');
  for(const invalid of [{mode:'replace',text:'new'},{...change,mode:'empty'},{...change,expected:''},
    {...change,expected:'x'.repeat(1800)},{...change,mode:'overwrite'},{...change,text:'\ud800'}]){
    assert.equal(code(await write(invalid)),'invalid_write');
  }
  assert.equal(native.calls.filter(c=>c.op==='set_value').length,0);
  const token=(await inspect()).controls[0].token;
  const done=await call('write_text',{token,...change});
  assert.equal(code(done),undefined);assert.equal(value,'old\r\n秘密 +新');
  assert.doesNotMatch(JSON.stringify([obs,done,view()]),/秘密|private-id|\+新/);
  assert.equal(code(await call('write_text',{token,...change})),'snapshot_expired');
  miss=true;
  assert.equal(code(await write({mode:'replace',expected:value,text:'new'})),'write_unverified');
  miss=false;
  assert.equal(code(await write({mode:'replace',expected:value,text:'new'})),undefined);assert.equal(value,'new');
});

test('partial writes require exact complete text, one grapheme-safe match and a verified result',async t=>{
  const native=nativeFixture();
  Object.assign(native.target,{name:'example',klass:'Window',minimized:true});
  let value='🌻周一\r\n值班表',lost=false;
  native.call=async(op,args,identity,guard,verify)=>{
    guard();await verify();
    if(op==='get_window_state')return {readback:value,structuredContent:{pid:12,window_id:123,coordinate_frame:'window',
      elements:[{role:'Edit',enabled:true,element_token:'owned',is_password:false,actions:['set_value']}]}};
    assert.equal(op,'set_value');assert.equal(args.editMode,'patch');assert.equal(args.allowEdit,true);
    native.calls.push(args);
    if(!lost)value=value.replace(args.match,args.value);
    return {structuredContent:{delivery:{mode:'background'},effect:'confirmed'}};
  };
  const {ui,view,call}=local(t,{native});
  await ui('init');await ui('policy',{auto:true});
  const grant=allowEdit=>ui('use',{token:view().choices[0].token,allowEdit});
  const write=async args=>call('write_text',{token:(await call('inspect')).structuredContent.observation.controls[0].token,...args});
  await grant(false);
  const valid={mode:'patch',expected:'🌻周一\n值班表',match:'周一',text:'周三'};
  assert.equal(code(await write(valid)),'edit_not_authorized');
  await ui('stop');await ui('policy',{auto:true});await grant(true);
  for(const invalid of [{mode:'replace'},{match:''},{match:'不存在'},{match:'周一',text:'周一'},{match:valid.expected},
    {expected:'aaab',match:'aa'},{expected:'✈️ 周一',match:'✈'},{expected:'e\u0301nd',match:'e'},
    {expected:'日'.repeat(1799)+'x',match:'x',text:'新值'}]){
    assert.equal(code(await write({...valid,...invalid})),'invalid_write');
  }
  assert.equal(code(await write({...valid,expected:valid.expected+'!'})),'text_changed');
  assert.equal(native.calls.length,0);
  lost=true;assert.equal(code(await write(valid)),'write_unverified');
  lost=false;const result=await write(valid);
  assert.equal(code(result),undefined);assert.equal(value,'🌻周三\r\n值班表');
  assert.equal(native.calls.length,2);
  assert.doesNotMatch(JSON.stringify([view(),result]),/周一|周三|值班表/);
});

test('UIA snapshots map unique controls, double-check ranges and restrict keys to the advertised control',async t=>{
  const native=nativeFixture();
  Object.assign(native.target,{name:'example',klass:'QtWindow',minimized:true});
  const invoke=native.call;
  native.call=async(op,...args)=>op!=='get_window_state'?invoke(op,...args):{structuredContent:{
    pid:12,window_id:123,coordinate_frame:'window',layout_only:true,semantic_view:true,client_only:true,
    screenshot_width:300,screenshot_height:200,window_bounds:{x:-32000,y:-32000,width:300,height:200},
    elements:['Slider','Button','Button','Button'].map((role,i)=>({role,enabled:true,provider:'Qt',element_token:'private'+i,
      is_password:false,actions:i?['invoke']:['range'],range:i?undefined:[10,40,55],keys:i===2?['Home','Delete']:[],
      frame:{x:-32000+Math.min(i,2)*60,y:-31990,w:50,h:20}})),
  }};
  const {ui,view,call}=local(t,{native});
  await ui('init');await ui('policy',{auto:true});await ui('use',{token:view().choices[0].token});
  const see=async()=>(await call('inspect')).structuredContent.observation;
  let obs=await see();
  assert.deepEqual(obs.controls[0].range,{min:10,value:40,max:55});
  assert.deepEqual(obs.controls[2].keys,['Home']);
  assert.deepEqual(obs.controls[0].point,[25,20]);
  assert.doesNotMatch(JSON.stringify(obs),/private[0-9]|-32000/);
  const slider=obs.controls[0].token;
  assert.equal(code(await call('drag',{token:slider,value:56})),'invalid_control');
  assert.equal(code(await call('drag',{token:slider,value:NaN})),'invalid_parameters');
  assert.equal(code(await call('drag',{token:slider,value:22,toX:20})),'invalid_parameters');
  assert.equal(code(await call('press_key',{token:slider,key:'Home'})),'invalid_control');
  assert.equal(code(await call('press_key',{token:obs.controls[2].token,key:'Delete'})),'invalid_parameters');
  assert.equal(code(await call('click',{snapshot:obs.snapshot,x:129,y:21})),'use_control_token');
  assert.equal(native.calls.length,0);
  assert.equal(code(await call('click',{snapshot:obs.snapshot,x:86,y:21})),undefined);
  assert.equal(native.calls.at(-1).args.element_token,'private1');
  obs=await see();
  assert.equal(code(await call('drag',{token:obs.controls[0].token,value:22})),undefined);
  assert.equal(native.calls.at(-1).args.rangeValue,22);
  obs=await see();
  assert.equal(code(await call('press_key',{token:obs.controls[2].token,key:'Home'})),undefined);
  assert.equal(native.calls.at(-1).args.key,'Home');
});

// A drawing surface may expose no control tokens. Granting the mode locally
// binds the subsequent action to the original client PNG, never the JPEG.
async function staticSurface(t,{consent=true,controlsOnly=false,window={},body={},image=true}={}){
  const native=nativeFixture();
  Object.assign(native.target,{name:'local',klass:'QtSurface',...window});
  const data=await sharp({create:{width:300,height:200,channels:3,background:'#f2f8f7'}})
    .composite([{input:{create:{width:68,height:42,channels:3,background:'#223344'}},left:20,top:30}]).png().toBuffer();
  const get=[],invoke=native.call;
  const state={pid:12,window_id:123,coordinate_frame:'window',client_only:true,semantic_view:true,
    canvas_mode:'surface',elements:[],window_bounds:{x:0,y:0,width:300,height:200},
    screenshot_composited:false,screenshot_width:300,screenshot_height:200,...body};
  native.call=async(op,args,...rest)=>{
    if(op!=='get_window_state')return invoke(op,args,...rest);
    get.push(args);
    return {structuredContent:state,content:image&&args.include_screenshot?
      [{type:'image',mimeType:'image/png',data:data.toString('base64')}]:[]};
  };
  const kit=local(t,{native,controlsOnly});
  await kit.ui('init');await kit.ui('policy',{auto:true});
  await kit.ui('use',{token:kit.view().choices[0].token,...consent?{allowCanvas:true}:{}});
  const inspected=await kit.call('inspect');
  assert.equal(code(inspected),undefined);
  return {...kit,inspected,observation:inspected.structuredContent.observation,
    frameHash:createHash('sha256').update(data).digest('base64'),get};
}
test('only local consent enables drawing on a fresh, empty, noncomposited client surface',async t=>{
  const {inspected,observation:obs,native,get,call,frameHash,view}=await staticSurface(t);
  assert.equal(get[0].allowCanvas,true);
  assert.equal(view().allowCanvas,true);
  assert.equal(obs.canvas,true);
  assert.equal(obs.controlActionsOnly,undefined);
  assert.deepEqual(obs.canvasActions,['click','drag','scroll']);
  assert.equal(obs.via,true);
  assert.equal(obs.gestures,undefined);
  assert.doesNotMatch(JSON.stringify(inspected),/allowCanvas|canvasMode|canvasFrame/);
  assert(!JSON.stringify([inspected,view()]).includes(frameHash));
  const point={snapshot:obs.snapshot,x:30,y:41};
  assert.equal(code(await call('click',{...point,gesture:'double'})),'invalid_control');
  assert.equal(code(await call('click',{...point,canvasFrame:frameHash})),'invalid_parameters');
  assert.equal(code(await call('inspect',{allowCanvas:true})),'invalid_parameters');
  assert.equal(code(await call('drag',{...point,canvasMode:'forms',toX:60,toY:51})),'invalid_parameters');
  assert.equal(native.calls.length,0);
  const action=await call('drag',{...point,toX:74,toY:118,via:[{x:65,y:82}]});
  assert.equal(code(action),undefined);
  assert.equal(action.structuredContent.summary.confirmed,undefined);
  assert.deepEqual(native.calls.map(({op,args})=>[op,args.allowCanvas,args.canvasMode,args.canvasFrame,args.via]),
    [['drag',true,'surface',frameHash,[{x:65,y:82}]]]);
  assert.equal(code(await call('click',point)),'snapshot_expired');
  assert.equal(native.calls.length,1);
});
test('a model cannot enable canvas mode in controls-only, excluded apps, or without local consent',async t=>{
  for(const options of [{consent:false},{controlsOnly:true},{window:{name:'notepad',klass:'Notepad'}},
    {window:{name:'sample',klass:'Chrome_WidgetWin_1'}},{window:{name:'msedge'}}]){
    const {get,observation,native,call,view}=await staticSurface(t,options);
    assert.equal(get[0].allowCanvas,undefined);
    assert.equal(view().allowCanvas,false);
    assert.equal(observation.canvas,undefined);
    assert.ok((await call('click',{snapshot:observation.snapshot,x:42,y:33,allowCanvas:true})).isError);
    assert.equal(native.calls.length,0);
  }
});
test('a consented empty surface without a matching image never falls back to blind coordinates',async t=>{
  for(const options of [{image:false},{body:{screenshot_composited:true}},{body:{canvas_mode:'unknown'}},
    {body:{scan_limited:true}},{body:{screenshot_width:304}},{body:{layout_only:true,canvas_mode:null},image:false}]){
    const {observation:obs,native,call}=await staticSurface(t,options);
    assert.equal(obs.canvas,undefined);
    assert.equal(obs.layout,undefined);
    assert.equal(obs.via,undefined);
    assert.equal(code(await call('click',{snapshot:obs.snapshot,x:42,y:33})),'canvas_unavailable');
    assert.equal(native.calls.length,0);
  }
});
test('a discovered semantic control keeps token routing and Tk does not receive a wheel',async t=>{
  const elements=[{role:'Button',enabled:true,element_token:'button',is_password:false,actions:['invoke'],
    provider:'UIA',frame:{x:21,y:30,w:116,h:80}}];
  const {call,observation:obs,native}=await staticSurface(t,{body:{elements}});
  assert.equal(obs.canvas,undefined);
  assert.equal(obs.controlActionsOnly,true);
  assert.equal(code(await call('click',{snapshot:obs.snapshot,x:48,y:53})),undefined);
  assert.equal(native.calls[0].args.element_token,'button');
  assert.equal(native.calls[0].args.allowCanvas,undefined);
  const tk=await staticSurface(t,{window:{klass:'TkTopLevel'},body:{canvas_mode:'tk',semantic_view:false}});
  assert.deepEqual(tk.observation.canvasActions,['click','drag']);
  const point={snapshot:tk.observation.snapshot,x:36,y:40};
  assert.equal(code(await tk.call('scroll',{...point,steps:1})),'invalid_control');
  assert.equal(tk.native.calls.length,0);
  assert.equal(code(await tk.call('click',point)),undefined);
  assert.equal(tk.native.calls[0].args.canvasMode,'tk');
});

function pointerLab(t,{semantic=false}={}){
  const native=nativeFixture();
  Object.assign(native.target,{name:'example',klass:'Generated_'+randomUUID(),minimized:true});
  const invoke=native.call;
  const content={
    pid:12,window_id:123,coordinate_frame:'window',layout_only:true,semantic_view:semantic,client_only:true,
    screenshot_width:340,screenshot_height:240,window_bounds:{x:-32000,y:-32000,width:340,height:240},
    elements:[{role:'Button',enabled:true,element_token:'private',is_password:false,actions:['invoke'],
      frame:{x:-31980,y:-31980,w:80,h:70}}],
  };
  native.call=async(op,...args)=>op!=='get_window_state'?invoke(op,...args):{structuredContent:content};
  const kit=local(t,{native,approvalMs:2500});
  return {...kit,content,async start(auto=true){
    await kit.ui('init');
    if(auto)await kit.ui('policy',{auto:true});
    else await kit.ui('list');
    await kit.ui('use',{token:kit.view().choices[0].token});
    return (await kit.call('inspect')).structuredContent.observation;
  }};
}
test('an exact bounded mouse path can close a loop but cannot be edited during consent',async t=>{
  const {native,view,call,ui,start}=pointerLab(t);
  const obs=await start(false);
  assert.equal(obs.via,true);
  const path=[{x:241,y:18},{x:237,y:200},{x:20,y:200}];
  const values={snapshot:obs.snapshot,x:20,y:18,toX:20,toY:18,via:structuredClone(path)};
  const drag=call('drag',values);
  await eventually(()=>view().confirmation);
  assert.match(view().confirmation.label,/3 个途经点/);
  assert.match(view().confirmation.label,/241,18/);
  values.via[0].x=301;
  values.via.pop();
  await ui('answer',{id:view().confirmation.id,allow:true});
  assert.equal(code(await drag),undefined);
  assert.deepEqual(native.calls[0].args.via,path);
  assert.equal(native.calls[0].args.durationMs,420);
  const stale=call('drag',{...values,via:path});
  await eventually(()=>view().confirmation);
  await ui('answer',{id:view().confirmation.id,allow:true});
  assert.equal(code(await stale),'snapshot_expired');
  assert.equal(native.calls.length,1);
});
test('path and native gesture guards reject invalid, ambiguous and out-of-frame targets before dispatch',async t=>{
  const {native,call,start}=pointerLab(t);
  const {snapshot,controls,gestures}=await start();
  assert.deepEqual(gestures,['hover','double']);
  const route={snapshot,x:5,y:8,toX:66,toY:150};
  for(const via of [[],[{}],[{x:71,y:3,extra:'q'}],[null],Array(4),[[52,45]],'bad',null,
      Array(13).fill({x:4,y:8}),[{x:2,y:0.1}],[{x:-1,y:3}],[{x:401,y:55}],[{x:66,y:150}]]){
    assert.ok((await call('drag',{...route,via})).isError);
  }
  assert.equal(code(await call('click',{snapshot,x:3,y:4,gesture:'right'})),'invalid_parameters');
  assert.equal(code(await call('drag',{token:controls[0].token,value:3,via:[{x:2,y:8}]})),'invalid_parameters');
  assert.equal(native.calls.length,0);
  assert.equal(code(await call('click',{token:controls[0].token,gesture:'hover'})),undefined);
  assert.equal(native.calls[0].args.gesture,'hover');
  const seen=(await call('inspect')).structuredContent.observation;
  const click=await call('click',{x:40,y:30,snapshot:seen.snapshot,gesture:'double'});
  assert.equal(code(click),undefined);assert.equal(native.calls.at(-1).args.gesture,'double');
});
test('tree gestures require a fresh provider action, a token and verified readback',async t=>{
  const {native,call,start,content}=pointerLab(t,{semantic:true});
  const node=content.elements[0];
  Object.assign(node,{provider:'WPF',role:'TreeItem',label:'Folder',actions:['select','expand']});
  const {snapshot,controls}=await start(),{token}=controls[0];
  assert.deepEqual(controls[0].actions,['select','expand']);
  assert.equal(code(await call('click',{token,gesture:'collapse'})),'invalid_control');
  assert.equal(code(await call('click',{snapshot,x:15,y:17,gesture:'expand'})),'invalid_parameters');
  assert.equal(code(await call('click',{token,gesture:'expand',optionIndex:0})),'invalid_parameters');
  assert.equal(native.calls.length,0);
  assert.equal((await call('click',{token,gesture:'expand'})).structuredContent.summary.confirmed,true);
  assert.equal(native.calls[0].args.gesture,'expand');
  assert.equal(code(await call('click',{token,gesture:'expand'})),'snapshot_expired');
  node.actions=['select','collapse'];
  const second=(await call('inspect')).structuredContent.observation.controls[0].token;
  native.call=async()=>({structuredContent:{delivery:{mode:'background'},effect:'sent'}});
  assert.equal(code(await call('click',{token:second,gesture:'collapse'})),'action_unverified');
  assert.equal(code(await call('click',{token:second,gesture:'collapse'})),'snapshot_expired');
});
test('Win32 tree items offer only checked actions, without a pointer fallback on stale controls',async t=>{
  const {native,call,start,content}=pointerLab(t);
  Object.assign(content.elements[0],{provider:'MSAA',role:'TreeItem',actions:['select','collapse']});
  const {controls:[{token}]}=await start();
  for(const gesture of ['expand','double','hover'])
    assert.equal(code(await call('click',{token,gesture})),'invalid_control');
  assert.equal(code(await call('scroll',{token,steps:1})),'invalid_control');
  assert.equal(native.calls.length,0);
  assert.equal((await call('click',{token,gesture:'collapse'})).structuredContent.summary.confirmed,true);
  assert.equal(code(await call('click',{token})),'snapshot_expired');
  const fresh=(await call('inspect')).structuredContent.observation.controls[0].token;
  assert.equal((await call('click',{token:fresh})).structuredContent.summary.confirmed,true);
  assert.ok(native.calls.every(c=>c.args.element_token==='private'&&c.args.x===undefined));
});
test('an ordinary window cannot opt into virtual tree actions through a label or role',async t=>{
  const {native,call,start,content}=pointerLab(t);
  Object.assign(content.elements[0],{role:'TreeItem',actions:['expand']});
  const {controls:[{token}]}=await start();
  assert.equal(code(await call('click',{token,gesture:'expand'})),'invalid_control');
  assert.equal(native.calls.length,0);
});
test('provider-only surfaces never fall through to raw gestures or a replacement document',async t=>{
  const {native,call,start,content}=pointerLab(t,{semantic:true});
  content.semantic_scope='private-document-ref';
  const obs=await start();
  assert.doesNotMatch(JSON.stringify(obs),/private-document-ref/);
  assert.equal(obs.gestures,undefined);assert.equal(obs.via,undefined);
  assert.equal(code(await call('drag',{snapshot:obs.snapshot,x:5,y:8,toX:66,toY:150,via:[{x:50,y:30}]})),'invalid_control');
  assert.equal(code(await call('click',{token:obs.controls[0].token,gesture:'double'})),'invalid_control');
  content.semantic_scope='private-replacement';
  const again=await call('inspect');
  assert.ok(again.isError);assert.doesNotMatch(JSON.stringify(again),/private-replacement/);
  assert.ok((await call('inspect')).isError);
  assert.equal(native.calls.length,0);
});

test('tab pixels require explicit sharing in addition to pairing, grant, and a fresh inspect',async t=>{
  const {ui,view,call,native}=local(t,{installed:false});
  await ui('init');await ui('pair');
  const ext=extension(view().code);
  Object.assign(ext.payload,{protocol:2,background:true,live:true});
  const post=await ext.connect();
  assert.equal((await post('/surface',{started:true})).ready,false);
  await eventually(()=>view().choices.length);
  await ui('use',{token:view().choices[0].token});
  assert.equal((await post('/surface')).ready,true);
  const png=await sharp({create:{width:320,height:200,channels:3,background:'white'}})
    .composite([{input:{create:{width:80,height:40,channels:3,background:'blue'}},top:45,left:92}])
    .png().toBuffer();
  async function inspect(surface){
    const q=call('inspect'),job=await post('/poll');
    assert.equal(job.task.image,true);
    assert.equal((await post('/surface',{started:true})).ready,false);
    const result={snapshot:randomUUID(),width:320,height:200,inactive:true,minimized:true,
      items:[],png:png.toString('base64'),surface};
    assert.equal((await post('/result',{id:job.id,ok:true,result})).status,200);
    return q;
  }
  const cold=await inspect(true);
  assert.equal(cold.structuredContent.observation.image,null);
  assert.equal(cold.content.length,1);
  assert.equal((await post('/surface',{started:true})).ready,true);
  assert.equal((await inspect(false)).content.length,1);
  const r=await inspect(true);
  assert.equal(r.content[1].type,'image');
  assert.equal(r.structuredContent.observation.imageSource,'sharedTab');
  assert.equal(r.structuredContent.observation.minimized,true);
  assert.equal(r.structuredContent.observation.inactiveTab,true);
  assert.equal(r.structuredContent.observation.temporaryRestore,false);
  assert.equal(native.calls.length,0);
});
test('the extension cannot start image sharing in a controls-only grant or with a legacy bridge',async t=>{
  for(const live of [true,false]){
    const web=createWebTab();t.after(()=>web.close());
    const binding={selectionKey:'one',observation:live?'controls':'visual'};
    const pair=await web.pair({chatId:'scope',selectionKey:'one'});
    const ext=extension(pair.code);
    Object.assign(ext.payload,{protocol:2,background:true,live});
    const post=await ext.connect(),target=web.target();
    const driver=withWebTab(nativeFixture(),web,{installed:()=>false});
    driver.onAuthorize(target,'scope',binding);
    const result=await post('/surface',{started:true});
    if(live)assert.equal(result.ready,false);else assert.equal(result.status,403);
    assert.equal(web.sharing(target),false);
    web.close();
    assert.equal(web.sharing(target),false);
  }
});
test('native single-choice lists use only advertised indices, with confirmation and a fresh token',async t=>{
  const native=nativeFixture(),base=native.call;
  Object.assign(native.target,{name:'sample',klass:'Fixture'});
  let phase=0;
  const choice={provider:'Win32',role:'List',enabled:true,is_password:false,actions:['choose'],state:'selected:4',
    options:[{optionIndex:4,label:'March',selected:true,disabled:false},
      {optionIndex:5,label:'April',selected:false,disabled:false}]};
  native.call=async(...args)=>{
    const r=await base(...args);
    if(args[0]==='get_window_state'){
      Object.assign(r.structuredContent,{office_key:null,elements:[
        {...choice,element_token:'list'},
        {...choice,role:'ComboBox',provider:'unrelated',element_token:'other'},
        {...choice,role:'ComboBox',is_password:true,element_token:'sensitive'},
        {...choice,options:[choice.options[1],choice.options[0]],element_token:'unsorted'},
      ]});
    }else if(phase++)r.structuredContent.effect='sent';
    return r;
  };
  const {call,view,ui}=local(t,{native,controlsOnly:true});
  await ui('init');await ui('policy',{auto:true});await ui('use',{token:view().choices[0].token});
  const see=async()=>(await call('inspect')).structuredContent.observation.controls;
  const controls=await see();
  assert.deepEqual(controls[0].options,choice.options);
  for(const {token,options} of controls.slice(1)){
    assert.equal(options,undefined);
    assert.equal(code(await call('click',{token,optionIndex:5})),'invalid_control');
  }
  const {token}=controls[0];
  assert.equal(code(await call('click',{token,optionIndex:1})),'invalid_control');
  assert.equal(phase,0);
  const outcome=await call('click',{token,optionIndex:5});
  assert.equal(outcome.structuredContent.summary.confirmed,true);
  assert.equal(native.calls.at(-1).args.element_token,'list');
  assert.equal(native.calls.at(-1).args.optionIndex,5);
  assert.ok((await call('click',{token,optionIndex:4})).isError);
  assert.equal(code(await call('click',{token:(await see())[0].token,optionIndex:5})),'action_unverified');
});

test('a text-only client adjusts a fractional HTML slider by token and cannot submit geometry',async t=>{
  const {ui,view,call}=local(t,{installed:false,controlsOnly:true});
  await ui('init');await ui('policy',{auto:true});await ui('pair');
  const client=extension(view().code);
  Object.assign(client.payload,{protocol:2,slider:true});
  const post=await client.connect();
  await eventually(()=>view().choices.length);
  await ui('use',{token:view().choices[0].token});
  const key=randomUUID(),snapshot=randomUUID(),range={min:10,max:90,value:25,step:0.5,base:10};
  const see=async()=>{
    const pending=call('inspect'),job=await post('/poll');
    assert.equal(job.task.image,false);
    await post('/result',{id:job.id,ok:true,result:{snapshot,width:300,height:200,minimized:true,
      items:[{role:'Slider',key,label:'Contrast',range,x:90,y:80}]}});
    const obs=(await pending).structuredContent.observation;
    assert.ok(obs.controlsOnly&&!obs.layout&&!obs.image&&!obs.snapshot&&!obs.controls[0].point);
    assert.deepEqual(obs.controls[0].range,range);
    return obs.controls[0].token;
  };
  const token=await see();
  const coords=await call('drag',{snapshot,x:0,y:1,toX:3,toY:4});
  assert.equal(code(coords),'invalid_parameters');
  assert.doesNotMatch(coords.structuredContent.hint,/toX/);
  for(const value of [13.7,91])assert.equal(code(await call('drag',{token:await see(),value})),'invalid_control');
  const pending=call('drag',{token:await see(),value:13.5}),job=await post('/poll');
  assert.deepEqual(job.task,{op:'drag',snapshot,key,rangeValue:13.5});
  await post('/result',{id:job.id,ok:true,result:{confirmed:true}});
  assert.equal(code(await pending),undefined);
});

test('frame controls require separate consent and a bounded frame ordinal',async t=>{
  for(const [frames,frame,ok] of [[false,1,false],[true,0,false],[true,9,false],[true,'1',false],[true,8,true]]){
    const {ui,view,call}=local(t,{installed:false});
    await ui('init');await ui('policy',{auto:true});await ui('pair');
    const client=extension(view().code);
    Object.assign(client.payload,{protocol:2,frames});
    const post=await client.connect();
    await eventually(()=>view().choices.length);
    assert.equal(view().frames,frames);
    await ui('use',{token:view().choices[0].token});
    const pending=call('inspect'),job=await post('/poll');
    assert.equal((await post('/result',{id:job.id,ok:true,result:{
      snapshot:randomUUID(),width:300,height:220,minimized:true,
      items:[{role:'Button',key:randomUUID(),label:'Save',frame,x:50,y:40}],
    }})).status,200);
    const result=await pending;
    if(ok){
      const obs=result.structuredContent.observation;
      assert.equal(obs.controls[0].frame,frame);
      assert.match(obs.frames,/token/);
    }else assert.equal(code(result),'snapshot_failed');
  }
});
test('paired pages v2 can stay inactive only by local choice and get only allowed DOM actions',async t=>{
  const {ui,view,call,native}=local(t,{installed:false});
  await ui('init');await ui('policy',{auto:true});await ui('pair');
  const client=extension(view().code);
  Object.assign(client.payload,{protocol:2,background:true});
  const post=await client.connect();
  await eventually(()=>view().choices.length);
  await ui('use',{token:view().choices[0].token,allowEdit:true,allowRestore:true});
  const input=randomUUID(),button=randomUUID(),select=randomUUID();
  const tasks=[];
  let viewId;
  const act=async(op,args,result)=>{
    const pending=call(op,args),job=await post('/poll');
    tasks.push(job.task);
    assert.equal((await post('/result',{id:job.id,ok:true,result})).status,200);
    return pending;
  };
  const see=async()=>{
    viewId=randomUUID();
    const obs=(await act('inspect',{},{
      snapshot:viewId,width:620,height:460,inactive:true,minimized:true,png:'must-be-ignored',
      items:[{role:'Edit',key:input,x:80,y:20,editable:true,keys:['End','x','Delete']},
        {role:'Button',key:button,x:60,y:70,keys:['Enter']},
        {role:'ComboBox',key:select,state:'selected:0',options:[
          {optionIndex:0,label:'first',selected:true},{optionIndex:1,label:'reserved',disabled:true},
          {optionIndex:2,label:'third'}]}],
    })).structuredContent.observation;
    assert.equal(obs.inactiveTab,true);assert.equal(obs.minimized,true);
    assert.equal(obs.temporaryRestore,false);assert.equal(obs.image,null);
    assert.equal(JSON.stringify(obs).includes(viewId),false);
    assert.deepEqual(obs.controls[0].keys,['End']);
    assert.deepEqual(tasks.at(-1),{op:'inspect',image:true,allowEdit:true});
    return obs.controls.map(c=>c.token);
  };
  let [editor,tap,menu]=await see();
  assert.equal(code(await call('write_text',{token:editor,mode:'patch',expected:'one two',match:'one',text:'three'})),
    'extension_update_required');
  assert.equal(code(await call('click',{token:menu,optionIndex:1})),'invalid_control');
  assert.equal(code(await call('click',{token:menu,optionIndex:3})),'invalid_control');
  assert.equal(code(await call('click',{token:menu,optionIndex:2,gesture:'double'})),'invalid_parameters');
  await act('click',{token:menu,optionIndex:2},{confirmed:true});
  assert.deepEqual(tasks.at(-1),{op:'click',snapshot:viewId,key:select,optionIndex:2});
  assert.equal(code(await call('press_key',{token:tap,key:'Enter'})),'snapshot_expired');
  [editor,tap]=await see();
  assert.equal(code(await call('press_key',{token:editor,key:'Enter'})),'invalid_control');
  await act('press_key',{token:tap,key:'Enter'},{confirmed:true});
  assert.deepEqual(tasks.at(-1),{op:'press_key',snapshot:viewId,key:button,pressKey:'Enter'});
  for(const gesture of ['double','hover']){
    [,tap]=await see();
    await act('click',{token:tap,gesture},{confirmed:true});
    assert.deepEqual(tasks.at(-1),{op:'click',snapshot:viewId,key:button,gesture});
  }
  [editor]=await see();
  const edit={text:' after',expected:'before',mode:'append'};
  await act('write_text',{token:editor,...edit},{confirmed:true});
  assert.deepEqual(tasks.at(-1),{op:'set_value',snapshot:viewId,key:input,value:edit.text,expected:edit.expected,editMode:'append'});
  [editor]=await see();
  await act('scroll',{token:editor,axis:'x',steps:-2},{confirmed:true});
  assert.deepEqual(tasks.at(-1),{op:'scroll',snapshot:viewId,key:input,axis:'x',steps:-2});
  assert.deepEqual(native.calls,[]);
});

test('the default page grant rejects an unsolicited inactive page and v1 never downgrades advanced actions',async t=>{
  for(const protocol of [1,2]){
    const {ui,view,call}=local(t,{installed:false});
    await ui('init');await ui('policy',{auto:true});await ui('pair');
    const client=extension(view().code);
    client.payload.protocol=protocol;
    const post=await client.connect();
    await eventually(()=>view().choices.length);
    await ui('use',{token:view().choices[0].token,allowEdit:true});
    const see=async inactive=>{
      const pending=call('inspect'),job=await post('/poll');
      await post('/result',{id:job.id,ok:true,result:{snapshot:randomUUID(),width:10,height:10,inactive,
        items:[{key:randomUUID(),role:'Edit',editable:true,keys:['End']}]}});
      return pending;
    };
    if(protocol===1){
      const {observation:obs}=(await see(false)).structuredContent,token=obs.controls[0].token;
      assert.equal(obs.editModes,undefined);assert.equal(obs.controls[0].keys,undefined);
      assert.equal(code(await call('click',{token,gesture:'hover'})),'invalid_control');
      assert.equal(code(await call('scroll',{token,steps:-1,axis:'x'})),'extension_update_required');
    }
    assert.equal(code(await see(true)),'web_changed');
    await ui('stop');
  }
});

test('plain field and Office preview values need a separate local grant and never appear in the panel state',async t=>{
  for(const allowRead of [true,false]){
    const native=nativeFixture();
    const original=native.call;
    native.call=async (...args)=>{
      const result=await original(...args);
      if(args[0]==='get_window_state')result.structuredContent.office_view={
        kind:'excel',firstRow:1,selected:'A1',cells:[{cell:'A1',text:'secret workbook value'},{cell:'B1',text:'x'.repeat(1801)},
          {cell:'A5!',text:'invalid address'}],
      };
      return result;
    };
    const {ui,view,call}=local(t,{native});
    await ui('init');await ui('policy',{auto:true});await ui('use',{token:view().choices[0].token,allowRead});
    assert.equal(code(await call('inspect',{allowRead:true})),'invalid_parameters');
    const result=await call('inspect'),obs=result.structuredContent.observation;
    assert.equal(!!native.calls.at(-1).args.allowRead,allowRead);
    assert.equal(!!obs.readText,allowRead);
    assert.equal(obs.editModes,undefined);
    assert.deepEqual(obs.officeView.cells,allowRead?[{cell:'A1',text:'secret workbook value'}]:undefined);
    assert.doesNotMatch(JSON.stringify([result.structuredContent.summary,view()]),/secret workbook value/);
    await ui('stop');
    const page=local(t,{installed:false});
    await page.ui('init');await page.ui('pair');
    const ex=extension(page.view().code);
    ex.payload.protocol=2;
    const post=await ex.connect();
    await eventually(()=>page.view().choices.length);
    await page.ui('use',{token:page.view().choices[0].token,allowRead});
    const next=page.call('inspect'),job=await post('/poll');
    assert.equal(!!job.task.allowRead,allowRead);
    const items=['abc','x'.repeat(1801),'a\u0001b','B','C','D','E'].map(text=>({role:'Edit',text,key:randomUUID()}));
    items.push({role:'Button',key:randomUUID(),text:'forged'});
    await post('/result',{id:job.id,ok:true,result:{snapshot:randomUUID(),width:240,height:180,items}});
    const frame=(await next).structuredContent.observation;
    assert.deepEqual(frame.controls.filter(c=>c.text!==undefined).map(c=>c.text),allowRead?['abc','B','C','D']:[]);
    assert.equal(frame.editModes,undefined);
    await page.ui('stop');
  }
});

test('an editor may identify a separate caption, never its private selector or a masked value',async t=>{
  const {start,content}=pointerLab(t,{semantic:true});
  content.elements=['left','labeledBy','unknown','left'].map((labelSource,i)=>({
    element_token:'private-editor-'+i,role:'Edit',enabled:true,is_password:i===3,labelSource,
    label:i===3?'hidden-title':'备忘 '+i,actions:['set_value'],plain_value:'private-text-'+i,
  }));
  const obs=await start();
  assert.deepEqual(obs.controls.map(v=>v.labelSource),['left','labeledBy',undefined,undefined]);
  assert.match(obs.fieldHint,/推断/);
  assert.doesNotMatch(JSON.stringify(obs),/private-|hidden-title|unknown/);
  assert.equal(obs.controls[3].editable,false);
});

test('inspection can search and page visible captions off camera without exposing field values',async t=>{
  const {call,content,native,start}=pointerLab(t);
  const reads=[],base=native.call;
  native.call=(op,opts,...args)=>{
    if(op==='get_window_state')reads.push(opts);
    return base(op,opts,...args);
  };
  content.elements=Array.from({length:221},(_,i)=>({...content.elements[0],label:'Box '+i,element_token:'internal-'+i,plain_value:'private'}));
  content.elements.push({...content.elements[0],is_password:true,label:'private-mask'});
  assert.equal((await start()).controls.length,140);
  const read=async a=>(await call('inspect',a)).structuredContent.observation;
  const noPhoto=await read({view:'controls'});
  assert(noPhoto.controlsOnly&&!noPhoto.image&&!noPhoto.layout&&!noPhoto.snapshot&&!noPhoto.controls[0].point);
  assert(!reads.at(-1).include_screenshot&&!reads.at(-1).scanMore);
  const pages=await read({match:'bOX',role:'button',offset:209,limit:10});
  assert.deepEqual(pages.selection,{offset:209,returned:10,matches:221,nextOffset:219});
  assert.equal(pages.controls[0].label,'Box 209');
  assert(!pages.image&&!pages.layout&&!pages.snapshot&&pages.controlsOnly);
  assert(reads.at(-1).scanMore&&!reads.at(-1).include_screenshot);
  assert.doesNotMatch(JSON.stringify(reads),/bOX/);
  const last=await read({role:'Button',offset:219,limit:10});
  assert.deepEqual(last.controls.map(c=>c.label),['Box 219','Box 220']);
  assert.deepEqual(last.selection,{offset:219,returned:2,matches:221});
  assert.equal(code(await call('click',{token:pages.controls[0].token})),'invalid_control');
  for(const match of ['internal','private','.*'])assert.equal((await read({match})).controls.length,0);
  const picked=await read({match:'Box 215'});
  assert.equal(picked.controls.length,1);
  assert.equal(code(await call('click',{token:picked.controls[0].token})),undefined);
  assert.equal(native.calls.at(-1).args.element_token,'internal-215');
  assert(reads.slice(1).every(r=>!r.include_screenshot));
});

test('malformed filters cannot broaden observation or force a screenshot',async t=>{
  const {call,start}=pointerLab(t);
  await start();
  for(const a of [{view:'image'},{limit:0},{limit:101},{limit:2.4},{offset:-1},{offset:320},{offset:'2'},
    {match:[]},{match:'   '},{match:'\u202E'},{match:'a'.repeat(81)},{match:'x\ny'},{role:1},{role:'.*'},{scanMore:true}]){
    assert.equal(code(await call('inspect',a)),'invalid_parameters');
  }
});

test('an HTML date field offers whole values, no appended text or ungranted contents',async t=>{
  const {ui,view,call}=local(t,{installed:false});
  await ui('init');await ui('policy',{auto:true});await ui('pair');
  const client=extension(view().code);
  client.payload.protocol=2;
  const post=await client.connect();
  await eventually(()=>view().choices.length);
  await ui('use',{token:view().choices[0].token,allowEdit:true});
  const key=randomUUID(),snapshot=randomUUID(),format={type:'date',min:'2025-01-01',step:'2'};
  const when='2025-03-02',value='2025-03-04';
  const see=async()=>{
    const pending=call('inspect',{role:'Edit',match:'Arrival'}),job=await post('/poll');
    assert.equal(job.task.image,false);
    assert.equal(job.task.scanMore,true);
    assert.doesNotMatch(JSON.stringify(job.task),/Arrival/);
    await post('/result',{id:job.id,ok:true,result:{snapshot,width:500,height:400,scanMore:true,items:[
      {role:'Edit',key,label:'Arrival',editable:true,text:when,format:{...format,hidden:'private'},x:37,y:33}]}});
    const obs=(await pending).structuredContent.observation;
    assert.ok(obs.controlsOnly&&!obs.layout&&!obs.image&&!obs.snapshot&&!obs.selection.limited);
    assert.equal(obs.controls.length,1);
    assert.deepEqual(obs.controls[0].format,format);
    assert.match(obs.formatHint,/min/);
    assert.doesNotMatch(JSON.stringify(obs),/private|2025-03-02/);
    return obs.controls[0].token;
  };
  assert.equal(code(await call('write_text',{token:await see(),mode:'append',text:'0',expected:when})),'invalid_write');
  const written=call('write_text',{token:await see(),mode:'replace',text:value,expected:when});
  const work=await post('/poll');
  assert.deepEqual(work.task,{op:'set_value',key,snapshot,value,expected:when,editMode:'replace'});
  await post('/result',{id:work.id,ok:true,result:{confirmed:true}});
  assert.equal(code(await written),undefined);
});

test('a token-only HTML drop binds both ends to a single observation and shows both labels at approval',async t=>{
  const {ui,view,call}=local(t,{installed:false,controlsOnly:true});
  await ui('init');await ui('pair');
  const client=extension(view().code);
  Object.assign(client.payload,{protocol:2,cards:true});
  const post=await client.connect();
  await eventually(()=>view().choices.length);
  await ui('use',{token:view().choices[0].token});
  const key=randomUUID(),toKey=randomUUID(),snapshot=randomUUID(),other=randomUUID();
  const see=async()=>{
    const pending=call('inspect'),job=await post('/poll');
    assert.equal(job.task.image,false);
    await post('/result',{id:job.id,ok:true,result:{snapshot,width:300,height:200,minimized:true,
      items:[{role:'ListItem',key,transfer:'drag',label:'Review A',x:30,y:40},
        {role:'List',key:toKey,transfer:'drop',label:'Done',x:180,y:40},
        {role:'List',key:other,transfer:'drop',label:'Hold',x:260,y:40}]}});
    const obs=(await pending).structuredContent.observation;
    assert.ok(obs.controlsOnly&&!obs.image&&!obs.snapshot&&!obs.controls[0].point);
    assert.deepEqual(obs.controls.map(c=>c.actions),[['drag','drop'],['drop'],['drop']]);
    return obs.controls.map(c=>c.token);
  };
  const [old]=await see(),[token,toToken,third]=await see();
  for(const args of [{token,toToken:token},{token,toToken,value:1},{token,toToken,durationMs:100},{toToken},{token,toToken:null}]){
    assert.equal(code(await call('drag',args)),'invalid_parameters');
  }
  for(const args of [{token:old,toToken},{token,toToken:old},{token:toToken,toToken:token}]){
    assert.equal(code(await call('drag',args)),'invalid_control');
  }
  assert.ok(!view().confirmation);
  const args={token,toToken},moving=call('drag',args);
  await eventually(()=>view().confirmation);
  assert.match(view().confirmation.label,/Review A.*Done/);
  assert.ok(!view().confirmation.label.includes(token));
  args.toToken=third;
  await ui('answer',{id:view().confirmation.id,allow:true});
  const job=await post('/poll');
  assert.deepEqual(job.task,{op:'drag',snapshot,key,toKey});
  await post('/result',{id:job.id,ok:true,result:{confirmed:true}});
  const sent=await moving;
  assert.equal(code(sent),undefined);
  assert.match(sent.content[0].text,/重新查看/);
  assert.equal(code(await call('drag',{token,toToken})),'snapshot_expired');
  const [a,b]=await see(),fail=call('drag',{token:a,toToken:b});
  await eventually(()=>view().confirmation);
  await ui('answer',{id:view().confirmation.id,allow:true});
  const refused=await post('/poll');
  await post('/result',{id:refused.id,ok:false,error:'drop_refused'});
  assert.equal(code(await fail),'drop_refused');
});
test('a connection without drop capability or a frame cannot smuggle a transfer target into controls',async t=>{
  for(const cards of [false,true]){
    const {ui,view,call}=local(t,{installed:false,controlsOnly:true});
    await ui('init');await ui('policy',{auto:true});await ui('pair');
    const client=extension(view().code);
    Object.assign(client.payload,{protocol:2,cards,frames:true});
    const post=await client.connect();
    await eventually(()=>view().choices.length);
    await ui('use',{token:view().choices[0].token});
    const pending=call('inspect'),job=await post('/poll');
    await post('/result',{id:job.id,ok:true,result:{snapshot:randomUUID(),width:300,height:200,minimized:true,
      items:[{key:randomUUID(),role:'List',label:'unexpected',transfer:'drop',...cards?{frame:1}:{},x:70,y:90}]}});
    assert.equal(code(await pending),'snapshot_failed');
  }
});

test('web control scroll directions are axis-specific, combined with drop, and checked before approval',async t=>{
  const {ui,view,call}=local(t,{installed:false,controlsOnly:true});
  await ui('init');await ui('pair');
  const client=extension(view().code);
  Object.assign(client.payload,{protocol:2,cards:true});
  const post=await client.connect();
  await eventually(()=>view().choices.length);
  await ui('use',{token:view().choices[0].token});
  const key=randomUUID(),doc=randomUUID(),snapshot=randomUUID();
  const pending=call('inspect'),inspect=await post('/poll');
  await post('/result',{id:inspect.id,ok:true,result:{snapshot,width:300,height:200,minimized:true,
    items:[{role:'List',label:'Notes',transfer:'drop',scrollDirections:['left','down'],key,x:30,y:40},
      {role:'Document',key:doc,scrollDirections:[],x:180,y:40}]}});
  const obs=(await pending).structuredContent.observation;
  const [a,b]=obs.controls;
  assert.deepEqual(a.actions,['drop','scroll','scroll_x']);
  assert.deepEqual(a.scrollDirections,['left','down']);
  assert.deepEqual(b.scrollDirections,[]);
  for(const request of [{token:a.token,steps:1},{token:a.token,axis:'x',steps:1},{token:b.token,steps:-1}]){
    const refused=await call('scroll',request);
    assert.equal(code(refused),'web_at_limit');
    assert.match(refused.content[0].text,/scrollDirections/);
    assert.ok(!view().confirmation);
  }
  const start=call('scroll',{token:a.token,axis:'x',steps:-1});
  await eventually(()=>view().confirmation);
  await ui('answer',{id:view().confirmation.id,allow:true});
  const job=await post('/poll');
  assert.deepEqual(job.task,{op:'scroll',key,axis:'x',steps:-1,snapshot});
  await post('/result',{id:job.id,ok:true,result:{confirmed:true}});
  assert.equal(code(await start),undefined);
});

test('a text selection needs a current, whole, readable field with unambiguous grapheme boundaries',async t=>{
  const value='甲🌻 11 11 ✈️ e\u0301\r\n交接\n完成',piece='交接\r\n完成';
  for(const allowRead of [false,true]){
    const native=nativeFixture();
    Object.assign(native.target,{name:'example',klass:'Window',minimized:true});
    let effect='confirmed';
    native.call=async(op,args,id,guard,verify)=>{
      guard();await verify();
      if(op==='get_window_state'){
        const field={enabled:true,role:'Edit',is_password:false,provider:'UIA',text_range:true,
          actions:['set_value'],plain_value:value};
        const elements=[field,{...field,text_range:false},{...field,is_password:true},
          {...field,plain_value:'a'.repeat(1801)},field,field,field].map((v,i)=>({...v,element_token:'local'+i}));
        return {structuredContent:{pid:12,window_id:123,semantic_view:true,coordinate_frame:'window',elements}};
      }
      native.calls.push({op,args});
      return {structuredContent:{delivery:{mode:'background'},effect}};
    };
    const {ui,view,call}=local(t,{native,controlsOnly:true});
    await ui('init');await ui('policy',{auto:true});await ui('use',{token:view().choices[0].token,allowRead});
    const see=async()=>(await call('inspect')).structuredContent.observation;
    const v=await see(),prior=v.controls[0].token;
    assert.equal(!!v.selectionHint,allowRead);
    assert.equal(!!v.controls[0].selectText,allowRead);
    assert.ok(!v.controls[1].selectText&&!v.controls.at(-1).selectText);
    assert.ok(!v.controls.some(c=>c.selectText&&!c.text));
    assert.equal(v.editModes,undefined);
    if(!allowRead){
      assert.equal(v.controls[0].text,undefined);
      assert.equal(code(await call('drag',{token:prior,selectText:piece})),'invalid_parameters');
      assert.equal(native.calls.length,0);
      continue;
    }
    const {controls}=await see(),token=controls[0].token;
    for(const one of ['',null,4,'z'.repeat(1801),'11','✈','e','\udfff','\0','无此片段']){
      assert.equal(code(await call('drag',{token,selectText:one})),'invalid_selection');
    }
    for(const args of [{value:2},{toToken:'other'},{durationMs:500}]){
      assert.equal(code(await call('drag',{token,selectText:piece,...args})),args.value?'invalid_selection':'invalid_parameters');
    }
    for(const old of [prior,controls[1].token,controls.at(-1).token]){
      assert.equal(code(await call('drag',{token:old,selectText:piece})),'invalid_control');
    }
    assert.equal(native.calls.length,0);
    const result=await call('drag',{token,selectText:piece});
    assert.equal(result.structuredContent.summary.confirmed,true);
    const [{op,args}]=native.calls;
    assert.equal(op,'drag');assert.equal(args.element_token,'local0');assert.equal(args.selectText,piece);
    assert.equal(args.expected,value);assert.equal(args.allowRead,true);assert.ok(!args.allowEdit);
    assert.doesNotMatch(JSON.stringify([view(),result]),/交接|甲🌻|local0/);
    assert.equal(code(await call('drag',{token,selectText:piece})),'snapshot_expired');
    effect='sent';
    const fresh=(await see()).controls[0];
    assert.equal(code(await call('drag',{token:fresh.token,selectText:value})),'action_unverified');
  }
});

test('a web selection is bound to the paired extension, original value and one local approval',async t=>{
  const {ui,view,call}=local(t,{installed:false,controlsOnly:true});
  await ui('init');await ui('pair');
  const client=extension(view().code);
  Object.assign(client.payload,{protocol:2,cards:true,textRange:true});
  const post=await client.connect();
  await eventually(()=>view().choices.length);
  await ui('use',{token:view().choices[0].token,allowRead:true});
  const key=randomUUID(),snapshot=randomUUID(),text='单号 7423';
  const pending=call('inspect'),job=await post('/poll');
  assert.equal(job.task.allowRead,true);assert.equal(job.task.allowEdit,undefined);
  await post('/result',{id:job.id,ok:true,result:{snapshot,width:340,height:206,minimized:true,
    items:[{role:'Edit',key,label:'备注',editable:false,text,textRange:true,x:130,y:40}]}});
  const {controls:[field]}=(await pending).structuredContent.observation;
  assert.equal(field.editable,false);assert.equal(field.selectText,true);
  const args={token:field.token,selectText:'7423'},action=call('drag',args);
  await eventually(()=>view().confirmation);
  assert.match(view().confirmation.label,/选中 4 个字符.*备注/);
  assert.doesNotMatch(JSON.stringify(view()),/7423/);
  args.selectText='单号';
  await ui('answer',{id:view().confirmation.id,allow:true});
  const work=await post('/poll');
  assert.deepEqual(work.task,{op:'drag',snapshot,key,selectText:'7423',expected:text});
  await post('/result',{id:work.id,ok:true,result:{confirmed:true}});
  const response=await action;
  assert.equal(response.structuredContent.summary.confirmed,true);
  assert.doesNotMatch(JSON.stringify(response),/7423/);
});

test('web targets cannot advertise text selection without a negotiated capability and complete preview',async t=>{
  for(const textRange of [false,true]){
    const {ui,view,call}=local(t,{installed:false});
    await ui('init');await ui('pair');
    const client=extension(view().code);
    Object.assign(client.payload,{protocol:2,textRange});
    const post=await client.connect();
    await eventually(()=>view().choices.length);
    await ui('use',{token:view().choices[0].token,allowRead:true});
    const pending=call('inspect'),job=await post('/poll');
    await post('/result',{id:job.id,ok:true,result:{snapshot:randomUUID(),width:330,height:202,
      items:[{role:'Edit',key:randomUUID(),textRange:true,...textRange?{}:{text:'old'},x:42,y:74}]}});
    assert.equal(code(await pending),'snapshot_failed');
  }
});

function editorFixture(t,{locked=false,read=true,effect='confirmed',modify=()=>{},id='sci3:'+'A'.repeat(43)+'='}={}){
  const native=nativeFixture();
  Object.assign(native.target,{name:'example',klass:'Window',minimized:true,title:'Text - Editor',documentId:id});
  let value=locked?'只读样本':'';
  const writes=[];
  native.call=async(op,args,identity,guard,verify)=>{
    guard();await verify();
    if(op==='get_window_state')return {readback:value,structuredContent:{pid:12,window_id:123,coordinate_frame:'window',
      elements:[{role:'Edit',label:'Scintilla',enabled:true,is_password:false,provider:'Scintilla',text_range:true,
        element_token:id,plain_value:value,keys:['ArrowUp','Home'],actions:locked?['scroll']:['scroll','set_value'],is_read_only:locked}]}};
    if(op==='set_value'){
      writes.push(args.value);
      value=args.editMode==='append'?value+args.value:args.value;
      modify(native.target);
    }else assert.ok(['scroll','press_key','drag'].includes(op));
    return {structuredContent:{delivery:{mode:'background'},effect}};
  };
  const {ui,view,call}=local(t,{native,controlsOnly:true});
  const start=async()=>{
    await ui('init');await ui('policy',{auto:true});
    await ui('use',{token:view().choices[0].token,allowRead:read,allowEdit:!locked});
  };
  return {call,start,view,target:native.target,writes,inspect:async()=>(await call('inspect')).structuredContent.observation.controls[0]};
}

test('Scintilla accepts an exact dirty marker only after the confirmed write with a stable document',async t=>{
  for(const title of ['*Text - Editor','Text * Editor']){
    const {start,call,inspect,writes,target}=editorFixture(t,{modify:v=>{v.title=title;}});
    await start();
    const field=await inspect();
    assert.equal(field.writeLimit,64);
    assert.equal(field.allowTab,false);
    assert.equal(field.editable,true);
    assert.equal(field.text,'');
    assert.ok(!JSON.stringify(field).includes(target.documentId));
    for(const text of ['x'.repeat(65),'\tword'])assert.equal(code(await call('write_text',{token:field.token,text})),'invalid_write');
    assert.deepEqual(writes,[]);
    const text='第一行🗺️\n下一行';
    assert.equal(code(await call('write_text',{token:field.token,text})),undefined);
    const next=await inspect();
    assert.equal(next.text,text);
    assert.equal(code(await call('write_text',{token:next.token,text:'尾',mode:'append',expected:text})),undefined);
    assert.equal((await inspect()).text,text+'尾');
    assert.deepEqual(writes,[text,'尾']);
  }
});

test('Scintilla never authorizes another document, a new title before input, or a dirty marker for an unrelated write',async t=>{
  for(const opts of [
    {before:v=>{v.title='*'+v.title;}},
    {before:v=>{v.documentId='sci3:'+'B'.repeat(43)+'=';}},
    {modify:v=>{v.title='Other * Editor';}},
    {modify:v=>{v.title='*'+v.title;v.documentId='sci3:'+'B'.repeat(43)+'=';}},
    {modify:v=>{v.title='*'+v.title;},effect:'sent'},
    {modify:v=>{v.title='*'+v.title;},id:'not-a-document'},
  ]){
    const {start,call,inspect,target,writes}=editorFixture(t,opts);
    await start();
    const {token}=await inspect();
    opts.before?.(target);
    assert.equal(code(await call('write_text',{token,text:'only once'})),'window_changed');
    assert.equal(writes.length,opts.before?0:1);
    assert.ok((await call('inspect')).isError);
  }
});

test('Scintilla grants read-only selection separately and rejects coordinate-style actions on a document token',async t=>{
  for(const read of [true,false]){
    const {start,call,inspect,writes}=editorFixture(t,{locked:true,read});
    await start();
    const field=await inspect();
    assert.equal(field.text,read?'只读样本':undefined);
    assert.equal(!!field.selectText,read);
    assert.equal(field.editable,false);
    assert.equal(field.writeLimit,undefined);
    const {token}=field;
    for(const [op,args] of [['click',{}],['scroll',{steps:1,axis:'x'}],['press_key',{key:'End'}]]){
      assert.equal(code(await call(op,{token,...args})),'invalid_control');
    }
    const result=await call('drag',{token,selectText:'样本'});
    assert.equal(result.structuredContent.summary.confirmed,read?true:undefined);
    assert.deepEqual(writes,[]);
  }
});

test('field previews follow the requested caption page only under a separate read grant',async t=>{
  for(const allowRead of [false,true]){
    const {native,content,call,ui,view}=pointerLab(t,{semantic:true});
    content.elements=Array.from({length:12},(_,i)=>({...content.elements[0],role:'Edit',label:'Row '+i,
      actions:['set_value'],element_token:'row-'+i,plain_value:'hidden-'+i}));
    const reads=[],base=native.call;
    native.call=(op,opts,...args)=>{
      if(op==='get_window_state')reads.push(opts);
      // A broken provider might return every value despite the filter.
      return base(op,opts,...args);
    };
    await ui('init');await ui('policy',{auto:true});await ui('use',{token:view().choices[0].token,allowRead});
    const read=async args=>(await call('inspect',args)).structuredContent.observation;
    const page=await read({role:'edit',match:'roW',offset:7,limit:1});
    assert.deepEqual(page.selection,{offset:7,returned:1,matches:12,nextOffset:8});
    assert.equal(page.controls[0].label,'Row 7');
    assert.equal(page.controls[0].text,allowRead?'hidden-7':undefined);
    assert.doesNotMatch(JSON.stringify(page),/hidden-[068]/);
    assert.deepEqual(reads.at(-1).fieldPage,allowRead?{role:'edit',caption:'roW',offset:7,limit:1}:undefined);
    assert.equal((await read({match:'hidden-7'})).selection.matches,0);
    assert.equal((await read({role:'Button',match:'never-forward'})).selection.matches,0);
    assert.doesNotMatch(JSON.stringify(reads),/never-forward/);
    assert(reads.every(v=>!v.include_screenshot));
    if(!allowRead)assert.doesNotMatch(JSON.stringify(reads),/roW|hidden-/);
    assert.equal((await read({role:'Edit'})).controls.filter(v=>v.text).length,allowRead?4:0);
    assert.equal((await read({view:'controls'})).controls.length,12);
    assert.equal(reads.at(-1).fieldPage,undefined);
  }
});

test('scroll percentages are public but the revalidation stamp stays with the native worker',async t=>{
  for(const [semantic,provider] of [[true,'UIA'],[false,'Win32']]){
    const {native,call,start,content,view}=pointerLab(t,{semantic});
    const field=content.elements[0];
    Object.assign(field,{role:'Edit',provider,actions:['scroll'],is_read_only:true,
      vertical:{percent:0,stamp:'private-scroll-position'}});
    const top=await start();
    const control=top.controls[0];
    assert.equal(control.verticalPercent,0);
    assert.deepEqual(control.scrollDirections,['down']);
    assert.equal(control.editable,false);
    assert.doesNotMatch(JSON.stringify([top,view()]),/private-scroll-position|verticalStamp/);
    const token=control.token;
    assert.equal(code(await call('scroll',{token,steps:1})),'scroll_at_limit');
    assert.equal(code(await call('scroll',{token,axis:'x',steps:-1})),'scroll_at_limit');
    assert.equal(code(await call('scroll',{token,steps:-1,verticalStamp:'forged'})),'invalid_parameters');
    assert.equal(native.calls.length,0);
    const result=await call('scroll',{token,steps:-2});
    assert.equal(result.structuredContent.summary.confirmed,true);
    assert.equal(native.calls[0].args.verticalStamp,'private-scroll-position');
    assert.doesNotMatch(JSON.stringify([result,view()]),/private-scroll-position|verticalStamp/);
    field.vertical={percent:100,stamp:'bottom'};
    const see=async()=>(await call('inspect',{view:'controls'})).structuredContent.observation.controls[0];
    const last=await see();
    assert.deepEqual(last.scrollDirections,['up']);
    const run=native.call;
    native.call=async(op,...params)=>op==='scroll'?{structuredContent:{delivery:{mode:'background'},effect:'sent'}}:run(op,...params);
    assert.equal(code(await call('scroll',{token:last.token,steps:2})),'scroll_unverified');
    field.is_password=true;
    assert.equal((await see()).verticalPercent,undefined);
    field.is_password=false;
    field.vertical={percent:100.1,stamp:'invalid'};
    assert.equal((await see()).verticalPercent,undefined);
  }
});

test('web scrolling negotiates field metrics and keeps boundary actions off the parent page',async t=>{
  for(const [enabled,percent,expected] of [[false,0,false],[true,101,false],[true,'0',false],[true,0,true]]){
    const {call,ui,view}=local(t,{installed:false,controlsOnly:true});
    await ui('init');await ui('policy',{auto:true});await ui('pair');
    const client=extension(view().code);
    Object.assign(client.payload,{protocol:2,scrollMetrics:enabled});
    const post=await client.connect();
    await eventually(()=>view().choices.length);
    await ui('use',{token:view().choices[0].token});
    const key=randomUUID(),snapshot=randomUUID(),pending=call('inspect'),job=await post('/poll');
    assert.equal(job.task.scrollMetrics,enabled||undefined);
    await post('/result',{id:job.id,ok:true,result:{snapshot,width:360,height:220,minimized:true,
      items:[{role:'Edit',verticalPercent:percent,scrollDirections:['down'],key,x:120,y:40}]}});
    const value=await pending;
    if(!expected){
      assert.equal(code(value),'snapshot_failed');continue;
    }
    const item=value.structuredContent.observation.controls[0];
    assert.deepEqual(item.actions,['scroll']);
    assert.equal(item.verticalPercent,0);
    assert.equal(code(await call('scroll',{token:item.token,steps:2})),'web_at_limit');
    const request=call('scroll',{token:item.token,steps:-2});
    const action=await post('/poll');
    assert.equal(action.task.key,key);
    await post('/result',{id:action.id,ok:true,result:{confirmed:true}});
    assert.equal((await request).structuredContent.summary.confirmed,true);
  }
});

test('an editor input buffer is never the document or an editable field, even on the last page',async t=>{
  for(const allowRead of [false,true]){
    const {content,call,view,ui}=pointerLab(t,{semantic:true});
    const field=content.elements[0],value='例'.repeat(2025);
    Object.assign(field,{role:'Edit',context_only:true,provider:'Chrome',label:'',can_page:true,page_value:value,
      is_read_only:true,actions:[]});
    await ui('init');await ui('policy',{auto:true});
    await ui('use',{token:view().choices[0].token,allowRead,allowEdit:true});
    const observe=async args=>(await call('inspect',args)).structuredContent.observation;
    const start=async()=> (await observe({role:'Edit'})).controls[0];
    const first=await start();
    assert.equal(first.editable,false);
    assert.equal(first.contextOnly,true);
    assert.equal(first.readPage,allowRead||undefined);
    assert(!first.text&&!first.selectText);
    assert.equal(code(await call('write_text',{token:first.token,text:'new'})),'invalid_write');
    if(!allowRead){
      assert.equal(code(await call('inspect',{readPage:(await start()).token})),'invalid_parameters');
      continue;
    }
    const a=await observe({readPage:(await start()).token});
    const b=await observe({readPage:a.excerpt.nextPage});
    assert.equal(a.excerpt.text+b.excerpt.text,value);
    assert.ok(a.excerpt.contextOnly&&b.excerpt.contextOnly&&b.excerpt.complete);
    assert.match(b.note,/片段/);
    const cursor=(await observe({readPage:(await start()).token})).excerpt.nextPage;
    field.context_only=false;
    assert.equal(code(await call('inspect',{readPage:cursor})),'control_changed');
    field.context_only=true;
    for(const change of [{actions:['set_value']},{plain_value:'raw value'},{text_range:true},{is_read_only:false},
      {provider:'fake'},{keys:['Enter']}]){
      content.elements=[{...field,...change}];
      assert.equal(code(await call('inspect')),'snapshot_failed');
    }
  }
});

test('a field purpose carries no free-form names and cannot be searched without the read grant',async t=>{
  for(const allowRead of [false,true]){
    const {content,call,view,ui}=pointerLab(t,{semantic:true});
    const field=content.elements[0];
    Object.assign(field,{role:'Edit',label:'Search',labelSource:'purpose',provider:'Chrome',actions:['set_value']});
    await ui('init');await ui('policy',{auto:true});
    await ui('use',{token:view().choices[0].token,allowRead});
    const result=await call('inspect',{match:'search'});
    if(allowRead){
      const view=result.structuredContent.observation;
      assert.equal(view.controls[0].labelSource,'purpose');
      assert.match(view.fieldHint,/purpose/);
    }else assert.equal(code(result),'snapshot_failed');
    for(const change of [{label:'Search: secret'},{label:'Search\n'},{provider:'Qt'},{is_password:true}]){
      content.elements=[{...field,...change}];
      const bad=await call('inspect',{match:'zzz'});
      assert.equal(code(bad),'snapshot_failed');
      assert.doesNotMatch(JSON.stringify(bad),/secret/);
    }
  }
});

test('a read grant unlocks only one bound excerpt at a time, never an action token or a partial write value',async t=>{
  for(const allowRead of [false,true]){
    const {native,content,view,ui,call}=pointerLab(t,{semantic:true});
    const first='A'.repeat(1799),original=first+'👩‍🔬\r\n'+('文字'.repeat(948))+' end';
    const editor=content.elements[0];
    Object.assign(editor,{role:'Edit',can_page:true,label:'Notes',actions:['set_value'],page_value:original});
    content.elements.push({...editor,element_token:'other',label:'Private',page_value:'private-value',is_password:true});
    const calls=[],base=native.call;
    native.call=(op,p,...rest)=>{calls.push(p);return base(op,p,...rest);};
    await ui('init');await ui('policy',{auto:true});
    await ui('use',{token:view().choices[0].token,allowRead,allowEdit:true});
    const read=async args=>(await call('inspect',args)).structuredContent.observation;
    const obs=await read({view:'controls'}),field=obs.controls[0];
    assert.equal(field.readPage,allowRead||undefined);
    assert.equal(obs.controls[1].readPage,undefined);
    assert.doesNotMatch(JSON.stringify([view(),obs]),/page_value|private-value|AAA/);
    const token=field.token;
    if(!allowRead){
      assert.ok((await call('inspect',{readPage:token})).isError);
      assert.equal(calls.length,1);
      continue;
    }
    for(const args of [{readPage:token,view:'controls'},{readPage:token,offset:0},{readPage:4},{readPage:null},{readPage:''}]){
      assert.equal(code(await call('inspect',args)),'invalid_parameters');
    }
    let v=await read({readPage:token});
    assert.equal(v.excerpt.text,first);
    assert.equal(calls.at(-1).fieldPage.readKey,editor.element_token);
    assert.equal(calls.at(-1).include_screenshot,false);
    assert.deepEqual(v.controls,[]);
    assert(!v.excerpt.complete&&!v.snapshot&&!v.image&&!v.editModes);
    assert.doesNotMatch(JSON.stringify(v),/page_value|private|digest|文字/);
    assert.doesNotMatch(JSON.stringify(view()),/page_value|private-value|AAA|digest|文字/);
    const next=v.excerpt.nextPage;
    assert.equal(code(await call('write_text',{token:next,mode:'replace',expected:first,text:'Stop'})),'snapshot_expired');
    v=await read({readPage:next});
    assert.equal(v.excerpt.start,1799);assert(v.excerpt.text.startsWith('👩‍🔬\n'));
    const last=await read({readPage:v.excerpt.nextPage});
    assert.equal(first+v.excerpt.text+last.excerpt.text,original.replace('\r\n','\n'));
    assert(last.excerpt.complete&&!last.excerpt.nextPage);
    assert.equal(code(await call('inspect',{readPage:next})),'snapshot_expired');
    assert.equal(native.calls.length,0);
  }
});

test('a stale continuation cannot return content from a different revision, control or grant',async t=>{
  const {content,call,view,ui}=pointerLab(t);
  const editor=content.elements[0],value='中'.repeat(5200);
  Object.assign(editor,{role:'Edit',label:'Notes',can_page:true,page_value:value,is_read_only:true});
  await ui('init');await ui('policy',{auto:true});
  await ui('use',{token:view().choices[0].token,allowRead:true});
  const start=async()=>(await call('inspect',{role:'Edit'})).structuredContent.observation.controls[0].token;
  const resume=async()=>(await call('inspect',{readPage:await start()})).structuredContent.observation.excerpt.nextPage;
  const change=await resume();
  editor.page_value='去'+value.slice(1);
  const changed=await call('inspect',{readPage:change});
  assert.equal(code(changed),'text_changed');
  assert.doesNotMatch(JSON.stringify(changed),/去中/);
  editor.page_value=value;
  assert.equal(code(await call('inspect',{readPage:change})),'snapshot_expired');
  const cursor=await resume();
  const same=await Promise.all([call('inspect',{readPage:cursor}),call('inspect',{readPage:cursor})]);
  assert.equal(same.filter(r=>!r.isError).length,1);
  const old=await resume();
  editor.is_password=true;
  assert.equal(code(await call('inspect',{readPage:old})),'control_changed');
  editor.is_password=false;
  const stale=await resume();
  await start();
  assert.ok((await call('inspect',{readPage:stale})).isError);
  for(const bad of ['\ud800','x'.repeat(65537),'X\u0000Y','X'+'\u0301'.repeat(1802)]){
    editor.page_value=bad;
    assert.equal(code(await call('inspect',{readPage:await start()})),'excerpt_unavailable');
  }
  editor.page_value=value;
  const revoked=await resume();
  await ui('stop');
  assert.ok((await call('inspect',{readPage:revoked})).isError);
});

test('web page reading needs explicit negotiation, permission and a matching prior page key',async t=>{
  for(const [pageRead,allowRead] of [[true,false],[false,true],[true,true]]){
    const {call,ui,view}=local(t,{installed:false,controlsOnly:true});
    await ui('init');await ui('policy',{auto:true});await ui('pair');
    const client=extension(view().code);
    Object.assign(client.payload,{protocol:2,scrollMetrics:true,pageRead});
    const post=await client.connect();
    await eventually(()=>view().choices.length);
    await ui('use',{token:view().choices[0].token,allowRead});
    const key=randomUUID(),snapshot=randomUUID(),pending=call('inspect'),job=await post('/poll');
    const allowed=pageRead&&allowRead;
    assert.equal(job.task.pageRead,allowed||undefined);
    const item={role:'Edit',key,canPage:true,pageValue:'NEVER-THIS-VALUE',x:55,y:72};
    await post('/result',{id:job.id,ok:true,result:{snapshot,width:360,height:220,items:[item]}});
    const v=await pending;
    assert.doesNotMatch(JSON.stringify(v),/NEVER/);
    const c=v.structuredContent.observation.controls[0];
    assert.equal(c.readPage,allowed||undefined);
    if(!allowed)continue;
    const read=call('inspect',{readPage:c.token}),action=await post('/poll');
    assert.equal(action.task.fieldPage.readKey,key);
    assert.equal(action.task.fieldPage.webSnapshot,snapshot);
    assert.equal(action.task.image,false);
    await post('/result',{id:action.id,ok:true,result:{snapshot:randomUUID(),width:360,height:220,
      items:[{...item,key:randomUUID()}]}});
    const fail=await read;
    assert.equal(code(fail),'control_changed');
    assert.doesNotMatch(JSON.stringify(fail),/NEVER/);
  }
});

test('report rows bind selection and scroll to the current view, and hide other columns by default',async t=>{
  for(const allowRead of [false,true]){
    const {native,content,call,ui,view}=pointerLab(t);
    const common={...content.elements[0],provider:'MSAA',is_read_only:true};
    const row={...common,role:'ListItem',label:'Invoice',state:'unselected',actions:['select'],element_token:'private-row',
      report:{number:8,detail:'Progress: internal'}};
    const list={...common,role:'List',label:'Billing',actions:['scroll'],element_token:'private-report',
      report:{first:7,last:15,total:80},vertical:{percent:8,stamp:'report-stamp'}};
    content.elements=[list,row];
    await ui('init');await ui('policy',{auto:true});await ui('use',{token:view().choices[0].token,allowRead});
    const read=async args=>(await call('inspect',args)).structuredContent.observation;
    const page=await read({view:'controls'});
    const [table,record]=page.controls;
    assert.deepEqual(table.visibleRows,{first:7,last:15,total:80});
    assert.deepEqual(table.scrollDirections,['up','down']);
    assert.equal(record.rowNumber,8);
    assert.equal(record.rowText,allowRead?'Progress: internal':undefined);
    assert.equal(record.state,'unselected');
    assert.equal(record.editable,false);
    assert.doesNotMatch(JSON.stringify(page),/private-row|private-report|report-stamp/);
    assert.equal((await read({match:'internal'})).selection.matches,0);
    const current=(await read({role:'ListItem'})).controls[0].token;
    assert.equal((await call('click',{token:current})).structuredContent.summary.confirmed,true);
    const token=(await read({role:'List'})).controls[0].token;
    assert.equal((await call('scroll',{token,steps:-5})).structuredContent.summary.confirmed,true);
    assert.deepEqual(native.calls.map(({op,args})=>[op,args.element_token,!!args.allowRead]),[
      ['click','private-row',allowRead],['scroll','private-report',allowRead],
    ]);
    assert.equal(native.calls[1].args.verticalStamp,'report-stamp');
    assert.doesNotMatch(JSON.stringify(view()),/internal|private-row|report-stamp/);
    row.report.number=0;
    list.report.last=81;
    const [badTable,badRow]=(await read()).controls;
    assert.equal(badTable.visibleRows,undefined);
    assert.equal(badRow.rowText,undefined);
    assert.equal(code(await call('click',{token:badRow.token})),'invalid_control');
    assert.equal(code(await call('scroll',{token:(await read()).controls[0].token,steps:-3})),'invalid_control');
    assert.equal(native.calls.length,2);
  }
});

test('passage view requires opt-in and an upgraded tab and accepts only text selection',async t=>{
  for(const [passages,textRange,allowRead] of [[true,true,false],[false,true,true],[true,false,true],[true,true,true]]){
    const {call,ui,view}=local(t,{installed:false,controlsOnly:true});
    await ui('init');await ui('policy',{auto:true});await ui('pair');
    const client=extension(view().code);
    Object.assign(client.payload,{protocol:2,passages,textRange});
    const post=await client.connect();
    await eventually(()=>view().choices.length);
    await ui('use',{token:view().choices[0].token,allowRead});
    const read={view:'passages'};
    if(!passages||!textRange||!allowRead){
      assert.equal(code(await call('inspect',read)),'invalid_parameters');
      continue;
    }
    for(const x of [{limit:2},{match:'value'},{readPage:'bogus'},{offset:0},{role:'Text'}])
      assert.equal(code(await call('inspect',{...read,...x})),'invalid_parameters');
    const item={role:'Text',key:randomUUID(),text:'early - 🌙 moon',textRange:true};
    async function inspect(items=[item]){
      const pending=call('inspect',read),job=await post('/poll');
      assert.equal(job.task.passages,true);
      assert.equal(job.task.image,false);
      assert.equal(job.task.allowRead,true);
      await post('/result',{id:job.id,ok:true,result:{passages:true,snapshot:randomUUID(),width:410,height:321,items}});
      return pending;
    }
    const page=(await inspect()).structuredContent.observation;
    const c=page.controls[0];
    assert.equal(page.passages,true);
    assert.equal(c.text,item.text);
    assert.equal(c.selectText,true);
    assert.equal(c.editable,false);
    assert.ok(!page.gestures&&!page.layout&&!page.editModes&&!page.snapshot);
    assert.equal(code(await call('click',{token:c.token})),'invalid_control');
    const field=(await inspect()).structuredContent.observation.controls[0];
    const pending=call('drag',{token:field.token,selectText:'🌙 moon'}),job=await post('/poll');
    assert.equal(job.task.key,item.key);
    assert.equal(job.task.expected,item.text);
    assert.equal(job.task.selectText,'🌙 moon');
    await post('/result',{id:job.id,ok:true,result:{confirmed:true}});
    const verified=await pending;
    assert.equal(verified.structuredContent.summary.confirmed,true);
    assert.doesNotMatch(JSON.stringify([verified,view()]),/moon|early/);
    for(const invalid of [[{...item,role:'Edit'}],[{...item,text:'hidden\0data'}],[{...item,x:41}],
      [{...item,text:'t'.repeat(1801)}],[0,1,2].map(()=>({...item,key:randomUUID(),text:'a'.repeat(1201)}))]){
      const fail=await inspect(invalid);
      assert.ok(fail.isError);
      assert.doesNotMatch(JSON.stringify(fail),/moon|early|hidden|aaaaa/);
    }
  }
});

test('table columns require a separate read grant and an explicit, currently offered column',async t=>{
  for(const [provider,key] of [['WinForms','msaa/7/grid/internal-grid-marker'],['Qt','g2:internal-grid-marker'],['WPF','g2:internal-grid-marker']]){
    for(const allowRead of [false,true]){
      const {native,content,call,ui,view}=pointerLab(t);
      const row={...content.elements[0],provider:provider==='WinForms'?'MSAA':provider,role:'ListItem',
        is_read_only:true,label:'#1',actions:['choose'],element_token:key,state:'partial',
        report:{number:1,scope:provider==='WPF'?'cell':'cellOrRow',detail:'Order=T123 · Place=North'},
        options:['Order','Place'].map((label,optionIndex)=>({label,optionIndex,disabled:false,selected:optionIndex===0}))};
      content.elements=[row];
      await ui('init');await ui('policy',{auto:true});await ui('use',{token:view().choices[0].token,allowRead});
      const see=async args=>(await call('inspect',args)).structuredContent.observation;
      const shown=await see({view:'controls'});
      assert.doesNotMatch(JSON.stringify(shown),/internal-grid-marker/);
      if(!allowRead){
        assert.equal(shown.controls.length,0);assert.doesNotMatch(JSON.stringify(shown),/T123|North/);
        continue;
      }
      const [record]=shown.controls;
      assert.equal(record.rowText,row.report.detail);
      assert.equal(record.state,'partial');
      assert.equal(record.selectionMode,row.report.scope);
      assert.deepEqual(record.options,row.options);
      assert.equal((await see({match:'North'})).selection.matches,0);
      const click=async args=>call('click',{token:(await see()).controls[0].token,...args});
      assert.equal(code(await click({})),'invalid_control');
      assert.equal(code(await click({optionIndex:2})),'invalid_control');
      assert.equal((await click({optionIndex:1})).structuredContent.summary.confirmed,true);
      const [{args}]=native.calls;
      assert.equal(args.element_token,key);assert.equal(args.optionIndex,1);assert.equal(args.allowRead,true);
      row.options[1].disabled=true;
      assert.equal(code(await click({optionIndex:1})),'invalid_control');
      row.options[1].disabled=false;row.report.detail='X'.repeat(321);
      const [hidden]=(await see()).controls;
      assert.equal(hidden.rowText,undefined);
      assert.equal(hidden.options,undefined);
      assert.equal(hidden.selectionMode,undefined);
      assert.deepEqual(hidden.actions,[]);
      assert.equal(code(await click({optionIndex:1})),'invalid_control');
      assert.equal(native.calls.length,1);
      assert.doesNotMatch(JSON.stringify(view()),/internal-grid-marker|T123|North/);
    }
  }
});

test('a lost write acknowledgement consumes the snapshot, never replays, and distinguishes a failed preflight',async t=>{
  for(const phase of ['before','stale_before','during','missing','timeout','invalid','changed','closed','stale_after']){
    const native=nativeFixture();
    Object.assign(native.target,{name:'example',klass:'Window',minimized:true});
    const sent=[];
    let allowed=true;
    native.call=async(op,args,identity,guard,verify)=>{
      await verify();guard();
      const fail=code=>{throw Object.assign(new Error('private detail'),{code});};
      if(op==='get_window_state'){
        if(allowed&&args.runtimeId){
          if(!sent.length&&phase==='before')fail('uia_unavailable');
          if(!sent.length&&phase==='stale_before'||sent.length&&phase==='stale_after')fail('minimized_stale');
          if(sent.length){
            if(phase==='missing')fail('uia_unavailable');
            if(phase==='timeout')fail('process_timeout');
            if(phase==='closed')fail('process_closed');
            if(phase==='invalid')fail('invalid_control');
            if(phase==='changed')fail('window_changed');
          }
        }
        return {readback:sent[0]??'',structuredContent:{pid:12,window_id:123,coordinate_frame:'window',
          elements:[{role:'Edit',enabled:true,element_token:'uid-private',is_password:false,actions:['set_value']}]}};
      }
      assert.equal(op,'set_value');
      sent.push(args.value);
      if(phase==='during')fail('write_unverified');
      return {structuredContent:{delivery:{mode:'background'},effect:'confirmed'}};
    };
    const {ui,view,call}=local(t,{native,controlsOnly:true});
    await ui('init');await ui('policy',{auto:true});
    await ui('use',{token:view().choices[0].token});
    const token=(await call('inspect')).structuredContent.observation.controls[0].token;
    const input={token,text:'private value'};
    const result=await call('write_text',input);
    const preflight={before:'uia_unavailable',stale_before:'minimized_stale'}[phase];
    assert.equal(code(result),preflight??(phase==='changed'?'window_changed':'write_unverified'),phase);
    assert.doesNotMatch(JSON.stringify(result),/private/);
    if(phase==='changed'){assert.equal(sent.length,1);continue;}
    if(!preflight)assert.match(result.structuredContent.hint,/勿自动重复/);
    if(phase==='stale_after')assert.doesNotMatch(result.structuredContent.hint,/未执行/);
    allowed=false;
    assert.equal(code(await call('write_text',input)),'snapshot_expired');
    assert.equal(code(await call('inspect')),undefined);
    assert.deepEqual(sent,preflight?[]:['private value']);
  }
});

test('repeated spans require a valid occurrence, checked against the full normalized graphemes',async t=>{
  const native=nativeFixture();
  Object.assign(native.target,{name:'form',klass:'Window',minimized:true});
  const original='一处🌻\r\n一处 aaab ✈️ ✈️ 一处';
  let current=original;
  native.call=async(op,args,id,guard,verify)=>{
    guard();await verify();
    if(op==='get_window_state'){
      const item={role:'Edit',element_token:'fixture',enabled:true,is_password:false,text_range:true,
        provider:'UIA',actions:['set_value'],plain_value:current};
      return {readback:current,structuredContent:{pid:12,window_id:123,semantic_view:true,coordinate_frame:'window',elements:[item]}};
    }
    native.calls.push({op,args});
    if(op==='set_value'){
      assert.equal(args.match,'一处');
      assert.equal(args.matchAt,5); // the emoji takes two UTF-16 units, CRLF is normalized
      current=current.slice(0,6)+args.value+current.slice(8);
    }
    return {structuredContent:{delivery:{mode:'background'},effect:'confirmed'}};
  };
  const {ui,view,call}=local(t,{native,controlsOnly:true});
  await ui('init');await ui('policy',{auto:true});
  await ui('use',{token:view().choices[0].token,allowEdit:true,allowRead:true});
  const see=async()=>(await call('inspect')).structuredContent.observation;
  const initial=await see(),token=initial.controls[0].token,args={token,selectText:'一处'};
  assert.match(initial.occurrenceHint,/occurrence/);
  for(const occurrence of ['2',null,0,-1,2.25,1801])
    assert.equal(code(await call('drag',{...args,occurrence})),'invalid_parameters');
  assert.equal(code(await call('drag',{...args,occurrence:4})),'invalid_selection');
  assert.equal(code(await call('drag',{token,selectText:'aa',occurrence:2})),'invalid_selection');
  assert.equal(code(await call('drag',{token,selectText:'✈',occurrence:2})),'invalid_selection');
  assert.equal(code(await call('drag',{token,value:3,occurrence:1})),'invalid_parameters');
  const expected=original.replace('\r\n','\n');
  const patch={token,expected,match:'一处',mode:'patch',text:'二处'};
  assert.equal(code(await call('write_text',{token,text:'some',occurrence:1})),'invalid_parameters');
  assert.equal(code(await call('write_text',{...patch,occurrence:4})),'invalid_write');
  assert.equal(code(await call('write_text',{...patch,match:'✈',occurrence:2})),'invalid_write');
  assert.equal(code(await call('write_text',{...patch,matchAt:5})),'invalid_parameters');
  assert.equal(native.calls.length,0);
  assert.equal(code(await call('drag',{...args,occurrence:1})),undefined);
  assert.equal(native.calls[0].args.matchAt,0);
  assert.equal(code(await call('drag',{...args,occurrence:2,token:(await see()).controls[0].token})),undefined);
  assert.equal(native.calls[1].args.matchAt,5);
  assert.ok(!('occurrence'in native.calls[1].args));
  const result=await call('write_text',{...patch,occurrence:2,token:(await see()).controls[0].token});
  assert.equal(code(result),undefined);
  assert.equal(current,'一处🌻\r\n二处 aaab ✈️ ✈️ 一处');
  assert.equal(native.calls.length,3);
  const before=(await see()).controls[0].token;
  current='moved\n'+current;
  assert.equal(code(await call('write_text',{...patch,occurrence:2,token:before,expected:current.slice(6)})),'text_changed');
  assert.equal(native.calls.length,3);
  assert.doesNotMatch(JSON.stringify([result,view()]),/一处|二处/);
});

test('the approval and browser requests pin the occurrence and an older extension never receives it',async t=>{
  for(const indexedText of [false,true]){
    const {ui,view,call}=local(t,{controlsOnly:true});
    await ui('init');await ui('pair');
    const client=extension(view().code);
    Object.assign(client.payload,{protocol:2,cards:true,textRange:true,patch:true,indexedText});
    const post=await client.connect();
    await eventually(()=>view().choices.length);
    await ui('use',{token:view().choices[0].token,allowRead:true,allowEdit:true});
    const text='甲 4332\n乙 4332';
    for(const write of [true,false]){
      const key=randomUUID(),snapshot=randomUUID(),pending=call('inspect'),job=await post('/poll');
      await post('/result',{id:job.id,ok:true,result:{snapshot,width:340,height:206,minimized:true,
        items:[{role:'Edit',key,label:'备注',editable:true,text,textRange:true,x:130,y:40}]}});
      const obs=(await pending).structuredContent.observation,token=obs.controls[0].token;
      assert.equal(!!obs.occurrenceHint,indexedText);
      const args=write?{token,expected:text,mode:'patch',match:'4332',text:'XXXX',occurrence:2}:
        {token,selectText:'4332',occurrence:2};
      const result=call(write?'write_text':'drag',args);
      if(!indexedText){
        assert.equal(code(await result),'invalid_parameters');
        assert.ok(!view().confirmation);
        continue;
      }
      await eventually(()=>view().confirmation);
      assert.match(view().confirmation.label,/第 2 处/);
      args.occurrence=1;
      await ui('answer',{id:view().confirmation.id,allow:true});
      const job2=await post('/poll');
      assert.equal(job2.task.matchAt,text.lastIndexOf('4332'));
      assert.equal(job2.task.expected,text);
      await post('/result',{id:job2.id,ok:true,result:{confirmed:true}});
      assert.equal(code(await result),undefined);
    }
  }
});

test('a Word excerpt can be selected in controls-only mode without enabling document edits',async t=>{
  for(const allowRead of [false,true]){
    const native=nativeFixture('word'),run=native.call;
    const text='Local code\nLocal code',excerpt={start:108,text,complete:false};
    native.call=async (...a)=>{
      const result=await run(...a),v=result.structuredContent;
      if(a[0]==='get_window_state'){
        v.office_view={kind:'word',excerpt};
        Object.assign(v.elements[0],{is_read_only:true,actions:[],text_range:true});
      }
      return result;
    };
    const {ui,view,call}=local(t,{native,controlsOnly:true});
    await ui('init');await ui('policy',{auto:true});
    await ui('use',{token:view().choices[0].token,allowRead});
    const obs=(await call('inspect')).structuredContent.observation;
    const {token,editable,selectText}=obs.controls[0];
    assert.equal(editable,false);assert.equal(!!selectText,allowRead);
    assert.equal(obs.editModes,undefined);
    const request={token,selectText:'code',occurrence:2};
    if(!allowRead){
      assert.doesNotMatch(JSON.stringify(obs),/Local code/);
      assert.equal(code(await call('drag',request)),'invalid_parameters');
      continue;
    }
    assert.deepEqual(obs.officeView.excerpt,excerpt);
    assert.equal(code(await call('click',{token})),'invalid_control');
    assert.equal(code(await call('write_text',{token,expected:text,mode:'replace',text:'x'})),'edit_not_authorized');
    assert.equal(code(await call('drag',{token,selectText:'code'})),'invalid_selection');
    assert.equal((await call('drag',request)).structuredContent.summary.confirmed,true);
    const {op,args}=native.calls.at(-1);
    assert.equal(op,'drag');assert.equal(args.expected,text);
    assert.equal(args.matchAt,text.lastIndexOf('code'));
    assert.ok(args.officeKey&&args.officeKey===args.element_token&&args.allowRead&&!args.allowEdit);
    assert.equal(code(await call('drag',request)),'snapshot_expired');
    assert.doesNotMatch(JSON.stringify(view()),/Local code/);
  }
});

test('web table rows are preview-only, limited and separate from the labels of their action targets',async t=>{
  const record={table:2,headings:['案号','任务','操作'],values:['K-012','装箱',null]};
  for(const [allowRead,tableRows] of [[false,true],[true,false],[true,true]]){
    const {call,ui,view}=local(t,{installed:false,controlsOnly:true});
    await ui('init');await ui('policy',{auto:true});await ui('pair');
    const client=extension(view().code);
    Object.assign(client.payload,{protocol:2,tableRows});
    const post=await client.connect();
    await eventually(()=>view().choices.length);
    await ui('use',{token:view().choices[0].token,allowRead});
    async function inspect(args,items){
      const pending=call('inspect',args),job=await post('/poll');
      assert.equal(!!job.task.allowRead,allowRead);
      if(args.role==='Row')assert.equal(job.task.fieldPage.limit,7);
      if(tableRows&&allowRead&&args.match)assert.equal(job.task.fieldPage.caption,args.match);
      await post('/result',{id:job.id,ok:true,result:{snapshot:randomUUID(),width:510,height:325,items}});
      return pending;
    }
    const button={role:'Button',key:randomUUID(),label:'处理',x:70,y:108};
    const attached={...button,rowContext:{...record,column:3,privateId:'not-for-view'}};
    if(!tableRows||!allowRead){
      const raw=await inspect({},[button]);
      assert.equal(raw.structuredContent.observation.tableHint,undefined);
      if(tableRows)assert.equal(code(await call('inspect',{role:'Row'})),'invalid_control');
      const response=await inspect({},[attached]);
      assert.equal(code(response),'snapshot_failed');
      assert.doesNotMatch(JSON.stringify(response),/K-012|not-for-view/);
      continue;
    }
    const rows=Array.from({length:8},(_,i)=>({key:randomUUID(),role:'Row',label:'',...i<7?{rowContext:record}:{}}));
    const result=await inspect({role:'Row',limit:80},rows);
    assert.equal(code(result),undefined);
    const page=result.structuredContent.observation;
    assert.equal(page.controls.length,7);
    assert.equal(page.selection.nextOffset,7);
    assert.ok(page.controls.every(v=>!v.token&&!v.editable&&v.role==='Row'));
    assert.deepEqual(page.controls[6].rowContext,record);
    assert.ok(page.tableHint);
    const found=await inspect({role:'Button',match:'处理'},[attached]);
    assert.doesNotMatch(JSON.stringify(found),/not-for-view/);
    const control=found.structuredContent.observation.controls[0];
    assert.ok(control.token);
    assert.equal(control.label,'处理');
    assert.deepEqual(control.rowContext,{...record,column:3});
    const invisible=await inspect({match:'K-012'},[attached]);
    assert.equal(invisible.structuredContent.observation.selection.matches,0);
    assert.doesNotMatch(JSON.stringify([invisible,view()]),/K-012|装箱/);
    for(const bad of [{column:0},{table:'first'},{column:4},{headings:['one','two']},
      {values:['a','b','\0']},{headings:['a','a','c']},{values:[{},null,null]},{values:[null,null,null]},
      {values:['x'.repeat(101),null,null]},{values:['a','\u202ex','c']}]){
      const res=await inspect({},[{...attached,rowContext:{...attached.rowContext,...bad}}]);
      assert.equal(code(res),'snapshot_failed');
    }
    assert.equal(code(await inspect({},[rows[0]])),'snapshot_failed');
    assert.equal(code(await inspect({role:'Row'},[{...rows[0],x:1}])),'snapshot_failed');
  }
});

test('single-run changes require negotiated patch support and cannot become full rewrites or multiline input',async t=>{
  for(const inlineText of [false,true]){
    const {ui,view,call}=local(t,{controlsOnly:true});
    await ui('init');await ui('pair');
    const client=extension(view().code);
    Object.assign(client.payload,{protocol:2,patch:true,inlineText});
    const post=await client.connect();
    await eventually(()=>view().choices.length);
    await ui('use',{token:view().choices[0].token,allowRead:true,allowEdit:true});
    const text='前文 核对甲 结尾';
    const key=randomUUID(),snapshot=randomUUID(),pending=call('inspect'),job=await post('/poll');
    await post('/result',{id:job.id,ok:true,result:{snapshot,width:340,height:206,minimized:true,
      items:[{role:'Edit',key,label:'备注',editable:true,text,patchOnly:true,x:130,y:40}]}});
    const seen=await pending;
    if(!inlineText){
      assert.equal(code(seen),'snapshot_failed');
      continue;
    }
    const obs=seen.structuredContent.observation,{token,patchOnly}=obs.controls[0];
    assert.ok(patchOnly&&obs.patchHint);
    for(const opt of [{mode:'replace',expected:text},{mode:'append',expected:text},{},
      {mode:'patch',match:'核对甲',expected:text,text:'a\nb'}]){
      assert.equal(code(await call('write_text',{token,text:'改',...opt})),'invalid_write');
      assert.ok(!view().confirmation);
    }
    const result=call('write_text',{token,text:'改',match:'核对甲',expected:text,mode:'patch'});
    await eventually(()=>view().confirmation);
    await ui('answer',{id:view().confirmation.id,allow:true});
    const job2=await post('/poll');
    assert.equal(job2.task.match,'核对甲');
    assert.equal(job2.task.expected,text);
    await post('/result',{id:job2.id,ok:true,result:{confirmed:true}});
    assert.equal(code(await result),undefined);
  }
});
