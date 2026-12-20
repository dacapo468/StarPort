// Opt in on Windows x64 with Python + pywin32 and a test-only managed runtime directory.
// The fixture owns the only window the test will authorize. No model calls or physical mouse input.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import sharp from 'sharp';
import {TurnMcp} from '../src/turn-mcp.mjs';
import {apply} from '../src/plugins/computer-use.mjs';
import {windowsDriver} from '../src/computer-use/maa-driver.mjs';
import {driverFiles,powershell} from '../src/computer-use/maa-runtime.mjs';

const root=process.env.STARPORT_MAA_TEST_DIR;
const skip=process.platform!=='win32'||process.arch!=='x64'||!root;
function receiver(t,...flags){
  const child=spawn('python',[fileURLToPath(new URL('./fixtures/maa-window.py',import.meta.url)),...flags],
    {windowsHide:true,stdio:['pipe','pipe','inherit']});
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const query=async command=>{
    if(command)child.stdin.write(command+'\n');
    const line=await lines.next();
    assert.equal(line.done,false,'Win32 fixture ended unexpectedly');
    return JSON.parse(line.value);
  };
  return {query,close:()=>child.stdin.end('exit\n')};
}
function standalone(t,...flags){
  assert.ok(!process.env.STARPORT_MAA_DIR);
  const driver=windowsDriver(root,driverFiles(root));
  const {query,close}=receiver(t,...flags);
  t.after(async()=>{try{await driver.dispose();}finally{close();}});
  return {driver,query};
}
test('Maa Win32 via the plugin and HTTP MCP, fully covered and minimized',{skip,timeout:150000},async t=>{
  assert.ok(!process.env.STARPORT_MAA_DIR,'Use an isolated, verified runtime for this test');
  await driverFiles(root).verified();
  const {query,close:closeReceiver}=receiver(t,'--markers');
  const routes=new Map(),turnMcp=new TurnMcp(),effects=[];
  const binding={provider:'test-provider',modelId:'test-model',approval:'ask',observation:'image',selectionKey:'fixture',persistedKey:'fixture'};
  const controller=new AbortController();
  t.after(async()=>{
    controller.abort();
    try{for(const close of effects.reverse())await close?.();}
    finally{closeReceiver();}
  });
  const initial=await query();
  assert.ok(initial.covered&&!initial.foreground);
  const chatId='maa-lab';
  apply({turnMcp,pluginDataDir:()=>root,effect(fn){effects.push(fn());},beforeDisable(){},broadcast(){},
    routes:{add(path,handle){routes.set(path,handle);}},ui:{register(){}},
    computerSelectionKey:()=>binding.selectionKey,computerTarget:async()=>({binding,supported:true})});
  async function api(action,args={}){
    const r=await routes.get('/api/computer-use')('POST',async()=>({chatId,action,...args}),{source:'local'});
    assert.equal(r.status,200,r.data.error);
    return r.data;
  }
  for(let wait=0;wait<100&&!(await api('state')).installed;wait++)await delay(100);
  assert.equal((await api('state')).engine,'MaaFramework');
  for(const minimized of [false,true]){
    if(minimized)await query('minimize');
    const list=await api('windows');
    const target=list.windows.find(item=>item.title===initial.title);
    assert.ok(target);
    assert.equal(target.minimized,minimized);
    const auth=await api('authorize',{selectionToken:target.selectionToken,version:list.version});
    let approve=true,id=0;
    const cards=[];
    const turn=await turnMcp.open({chatId,binding,signal:controller.signal,runId:'lab',stop(){},
      computerAuthorizationVersion:auth.authorization.version,requestApproval:async card=>{cards.push(card.toolName);return approve;}});
    const rpc=async(method,params={})=>{
      const response=await fetch(turn.url,{method:'POST',headers:{'Content-Type':'application/json',
        Accept:'application/json, text/event-stream',Authorization:'Bearer '+turn.env[turn.envKey]},
        body:JSON.stringify({id:++id,jsonrpc:'2.0',method,params})});
      assert.equal(response.status,200);
      const message=await response.json();
      assert.ok(!message.error,message.error?.message);
      return message.result;
    };
    const call=async(name,args={},error)=>{
      const response=await rpc('tools/call',{name:'computer_'+name,arguments:args});
      assert.equal(response.structuredContent?.summary?.errorCode,error,name+' '+response.structuredContent?.summary?.errorCode);
      assert.equal(!!response.isError,!!error);
      return response;
    };
    const check=async()=>{
      const state=await query('query');
      assert.equal(state.minimized,minimized);
      assert.equal(state.foreground,false);
      assert.equal(state.enabled,true);
      assert.equal(state.style,initial.style);
      assert.deepEqual(state.normal,initial.normal);
      assert.equal(state.password,'');
      if(!minimized)assert.equal(state.covered,true);
      return state;
    };
    const inspect=async(expectImage=true)=>{
      const marker=expectImage?(await query('mark')).marker:null;
      const result=await call('inspect');
      const data=JSON.parse(result.content[0].text.split('\n')[1]);
      assert.ok(data.snapshot);
      if(!expectImage){
        assert.equal(data.image,null);
        assert.equal(result.content.length,1);
        await check();
        return data;
      }
      assert.ok(data.image&&!data.note);
      const image=Buffer.from(result.content[1].data,'base64');
      assert.ok((await sharp(image).stats()).channels[0].stdev>5);
      assert.equal(data.controls.filter(c=>c.editable).length,1);
      const {info,data:pixels}=await sharp(image).greyscale().raw().toBuffer({resolveWithObject:true});
      assert.equal(info.width,initial.client[2]);
      assert.equal(info.height,initial.client[3]);
      assert.equal(marker.length,14);
      const values=marker.map((_,i)=>pixels[(24+16*i)*info.width+398]);
      const [dark,light]=values;
      assert.ok(light-dark>50,'Missing frame marker '+JSON.stringify(values));
      assert.deepEqual(values.map(v=>Number(Math.abs(v-light)<Math.abs(v-dark))),marker,'Wrong window or stale frame');
      await check();
      return data;
    };
    assert.deepEqual((await rpc('tools/list')).tools.map(t=>t.name).sort(),
      ['computer_click','computer_drag','computer_inspect','computer_scroll','computer_write_text']);
    let view=await inspect();
    const token=view.controls.find(c=>c.label==='RUN').token;
    approve=false;
    await call('click',{token},'approval_required');
    assert.deepEqual((await check()).events,[]);
    approve=true;
    await call('click',minimized?{snapshot:view.snapshot,x:70,y:45}:{token});
    assert.deepEqual((await check()).events,[['button']]);
    view=await inspect();
    const text='Maa · 42\n中文回读';
    await call('write_text',{token:view.controls.find(c=>c.editable).token,text});
    assert.equal((await check()).value,text.replace('\n','\r\n'));
    for(const steps of [-2,3]){
      view=await inspect();
      await call('scroll',{snapshot:view.snapshot,x:225,y:195,steps});
      assert.deepEqual((await check()).events.at(-1),['wheel',120*steps]);
    }
    for(const [y,toY] of [[290,192],[192,290]]){
      view=await inspect();
      const before=(await check()).events.length;
      await call('drag',{snapshot:view.snapshot,x:255,y,toX:255,toY,durationMs:320});
      const events=(await check()).events.slice(before);
      const down=events.findIndex(e=>e[0]==='down');
      assert.ok(down>=0);
      assert.deepEqual(events[down],['down',255,y]);
      assert.deepEqual(events.at(-1),['up',255,toY]);
      assert.ok(events.slice(down+1,-1).some(([event,x,middle])=>event==='move'&&x===255&&
        middle>Math.min(y,toY)&&middle<Math.max(y,toY)));
    }
    view=await inspect(false);
    await call('scroll',{token:view.controls.find(c=>c.label==='RUN').token,steps:-1});
    assert.deepEqual((await check()).events.at(-1),['wheel',-120]);
    view=await inspect(false);
    const tokenField=view.controls.find(c=>c.editable).token;
    await call('write_text',{token:tokenField,text:'do not overwrite'},'nonempty_document');
    assert.equal((await check()).value,text.replace('\n','\r\n'));
    await query('reset');
    view=await inspect(false);
    const longText=('长文\n'+(minimized?'乙':'甲').repeat(minimized?1797:392));
    const restores=(await check()).restores;
    await call('write_text',{token:view.controls.find(c=>c.editable).token,text:longText});
    const cycles=(await check()).restores-restores;
    assert.ok(minimized?cycles<=3:cycles===0);
    assert.equal((await check()).value,longText.replace('\n','\r\n'));
    assert.equal(cards.length,10);
    t.diagnostic('Verified '+longText.length+' UTF-16 units, nonempty edit refused, '+cycles+' restore events for the write');
    t.diagnostic((minimized?'minimized':'covered')+' · six distinct frame checks, click, text, wheel -2/+3, drag up/down, no foreground or style changes');
    turn.close();
    await api('revoke',{version:(await api('state')).version});
  }
});

test('Maa cancels a live drag and recovers after an unresponsive target',{skip,timeout:80000},async t=>{
  const {driver,query}=standalone(t);
  const initial=await query();
  const read=()=>driver.native('read',{hwnd:initial.hwnd});
  for(const command of ['interrupt','stall']){
    const minimized=await query('minimize');
    assert.ok(minimized.minimized);
    const window=await read();
    const controller=new AbortController();
    const guard=()=>controller.signal.throwIfAborted();
    await driver.warmup(guard);
    await query(command);
    const down=query();
    const result=driver.call('drag',{width:initial.client[2],height:initial.client[3],
      x:255,y:290,toX:255,toY:192,durationMs:1200,delivery_mode:'background'},
      window,guard,read,controller.signal).then(()=>new Error('unexpected_success'),e=>e);
    const first=await Promise.race([down,result]);
    assert.equal(first.down,true,first.message);
    controller.abort();
    await driver.stop();
    assert.match((await result).message,/process_closed|driver_stopping|aborted/i);
    const state=await query('query');
    assert.equal(state.minimized,true);
    assert.equal(state.enabled,true);
    assert.equal(state.foreground,false);
    assert.equal(state.style,initial.style);
    assert.deepEqual(state.normal,initial.normal);
    assert.deepEqual(state.events.find(e=>e[0]==='down'),['down',255,290]);
    assert.ok(!state.events.some(e=>e[0]==='move'&&e[2]===192));
    if(command!=='stall')assert.equal(state.events.at(-1)[0],'up');
    t.diagnostic(command+' · '+state.events.length+' mouse events, minimized, enabled and original placement restored');
  }
});

test('Win32 control state changes under the cover and after minimization',{skip,timeout:70000},async t=>{
  const {driver,query}=standalone(t,'--widgets');
  const initial=await query();
  assert.equal(initial.widgets.top,0);
  assert.equal(initial.widgets.pos,50);
  const read=()=>driver.native('read',{hwnd:initial.hwnd});
  const guard=()=>t.signal.throwIfAborted();
  await driver.warmup(guard);
  for(const minimized of [false,true]){
    let before=await query(minimized?'minimize':'query');
    const perform=async(name,args)=>{
      await driver.call(name,{...args,width:initial.client[2],height:initial.client[3],delivery_mode:'background'},
        await read(),guard,read,t.signal);
      const state=await query('query');
      assert.equal(state.minimized,minimized);
      assert.equal(state.enabled,true);
      assert.equal(state.foreground,false);
      assert.equal(state.style,initial.style);
      assert.deepEqual(state.normal,initial.normal);
      if(!minimized)assert.equal(state.covered,true);
      return state.widgets;
    };
    const label=minimized?'minimized':'covered';
    const down=await perform('scroll',{x:89,y:208,steps:-2});
    const up=await perform('scroll',{x:89,y:208,steps:2});
    t.diagnostic(label+' · first visible ListBox row '+[before.widgets.top,down.top,up.top].join(' → '));
    assert.ok(down.top>before.widgets.top&&up.top===before.widgets.top);
    const drag=([x,y],dy)=>perform('drag',{x,y,toX:x,toY:y+dy,durationMs:300});
    const lower=await drag(up.thumb,34);
    const higher=await drag(lower.thumb,-34);
    t.diagnostic(label+' · Trackbar position '+[up.pos,lower.pos,higher.pos].join(' → '));
    assert.ok(lower.pos>up.pos+10&&Math.abs(higher.pos-up.pos)<=2);
  }
});

test('minimized windows with existing layered attributes are left untouched',{skip,timeout:40000},async t=>{
  const {driver,query}=standalone(t);
  const initial=await query(), read=()=>driver.native('read',{hwnd:initial.hwnd});
  const layered=await query('layered');
  assert.ok(layered.minimized);
  assert.notEqual(layered.style,initial.style);
  await assert.rejects(driver.call('get_window_state',{include_screenshot:true},await read(),
    ()=>t.signal.throwIfAborted(),read,t.signal),{code:'minimized_unsupported'});
  const after=await query('query');
  assert.equal(after.minimized,true);
  assert.equal(after.style,layered.style);
  assert.equal(after.enabled,true);
  assert.equal(after.foreground,false);
  assert.deepEqual(after.normal,initial.normal);
  assert.deepEqual(after.events,[]);
});

test('WPF ValuePattern-only editor is read-only to avoid activating the owner',{skip,timeout:60000},async t=>{
  const file=fileURLToPath(new URL('./fixtures/maa-wpf.ps1',import.meta.url));
  const child=spawn(powershell,['-STA','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',file],
    {windowsHide:true,stdio:['pipe','pipe','inherit']});
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const driver=windowsDriver(root,driverFiles(root));
  t.after(async()=>{try{await driver.dispose();}finally{if(!child.stdin.writableEnded)child.stdin.end();}});
  const hwnd=Number((await lines.next()).value);
  assert.ok(Number.isSafeInteger(hwnd)&&hwnd>0);
  const read=()=>driver.native('read',{hwnd});
  const guard=()=>t.signal.throwIfAborted();
  const id=await read();
  assert.equal(id.pid,child.pid);
  const view=await driver.call('get_window_state',{include_screenshot:false},id,guard,read,t.signal);
  const field=view.structuredContent.elements.find(item=>item.role==='Edit');
  assert.equal(field?.is_read_only,true);
  assert.deepEqual(field.actions,[]);
  await assert.rejects(driver.call('set_value',{element_token:field.element_token,value:'blocked',delivery_mode:'background'},
    id,guard,read,t.signal),{code:'invalid_control'});
  child.stdin.end('finish\n');
  assert.equal((await lines.next()).value,'unchanged');
});
