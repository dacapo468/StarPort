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
    const baseline=await query(minimized?'minimize':'query');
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
      assert.equal(state.restores,baseline.restores,'background mode must never restore a minimized target');
      assert.equal(state.foreground,false);
      assert.equal(state.enabled,true);
      assert.equal(state.style,initial.style);
      assert.deepEqual(state.normal,initial.normal);
      assert.equal(state.password,'');
      if(!minimized)assert.equal(state.covered,true);
      return state;
    };
    const inspect=async(expectImage=true)=>{
      const marker=expectImage&&!minimized?(await query('mark')).marker:null;
      const result=await call('inspect');
      const data=JSON.parse(result.content[0].text.split('\n')[1]);
      assert.ok(data.snapshot);
      if(minimized){
        assert.equal(data.minimized,true);
        assert.equal(data.temporaryRestore,false);
        assert.deepEqual(data.layout,{width:initial.client[2],height:initial.client[3]});
      }
      if(!expectImage||minimized){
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
      ['computer_click','computer_drag','computer_inspect','computer_press_key','computer_scroll','computer_write_text']);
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
    assert.equal(cycles,0);
    assert.equal((await check()).value,longText.replace('\n','\r\n'));
    assert.equal(cards.length,10);
    t.diagnostic('Verified '+longText.length+' UTF-16 units, nonempty edit refused, '+cycles+' restore events for the write');
    t.diagnostic((minimized?'minimized layout':'covered · six distinct frame checks')+' · click, text, wheel -2/+3, drag up/down, no foreground or style changes');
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
    const inspect=async role=>{
      const view=await driver.call('get_window_state',{include_screenshot:false},await read(),guard,read,t.signal);
      const items=view.structuredContent.elements.filter(item=>item.role===role);
      assert.equal(items.length,1,role+' must be identifiable in '+label);
      return items[0];
    };
    const slider=await inspect('Slider');
    assert.deepEqual(slider.range,[0,higher.pos,100]);
    const numeric=await perform('drag',{element_token:slider.element_token,rangeValue:67});
    assert.equal(numeric.pos,67);
    assert.equal((await inspect('Slider')).range[1],67);
    await assert.rejects(perform('drag',{element_token:slider.element_token,rangeValue:40}),
      {code:'invalid_control'});
    assert.equal((await query('query')).widgets.pos,67);
    assert.equal((await perform('drag',{element_token:(await inspect('Slider')).element_token,rangeValue:50})).pos,50);
    const check=await inspect('CheckBox');
    assert.equal(check.state,'Off');
    assert.equal((await perform('click',{element_token:check.element_token})).checked,1);
    const changed=await inspect('CheckBox');
    assert.equal(changed.state,'On');
    assert.equal((await perform('click',{element_token:changed.element_token})).checked,0);
    for(const [key,expected] of [['ArrowDown',1],['End',2],['Home',0]]){
      const combo=await inspect('ComboBox');
      assert.ok(combo.keys?.includes(key));
      const s=await perform('press_key',{element_token:combo.element_token,key});
      assert.equal(s.choice,expected);
      assert.equal(s.popup,0);
      assert.equal((await inspect('ComboBox')).state,'selected:'+expected);
    }
    for(const [key,expected] of [['Home',0],['ArrowDown',1],['ArrowUp',0]]){
      const view=await driver.call('get_window_state',{include_screenshot:false},await read(),guard,read,t.signal);
      const list=view.structuredContent.elements.find(item=>item.role==='List'&&item.keys?.includes(key));
      assert.ok(list);
      assert.equal((await perform('press_key',{element_token:list.element_token,key})).selected,expected);
      assert.equal((await inspect('List')).state,'selected:'+expected);
    }
  }
});

test('minimized windows with existing layered attributes are left untouched',{skip,timeout:40000},async t=>{
  const {driver,query}=standalone(t);
  const initial=await query(), read=()=>driver.native('read',{hwnd:initial.hwnd});
  const layered=await query('layered');
  assert.ok(layered.minimized);
  assert.notEqual(layered.style,initial.style);
  const strict=await driver.call('get_window_state',{include_screenshot:true},await read(),
    ()=>t.signal.throwIfAborted(),read,t.signal);
  assert.equal(strict.structuredContent.layout_only,true);
  assert.deepEqual(strict.content,[]);
  await assert.rejects(driver.call('get_window_state',{include_screenshot:true,allowRestore:true},await read(),
    ()=>t.signal.throwIfAborted(),read,t.signal),{code:'minimized_unsupported'});
  const after=await query('query');
  assert.equal(after.minimized,true);
  assert.equal(after.style,layered.style);
  assert.equal(after.enabled,true);
  assert.equal(after.foreground,false);
  assert.deepEqual(after.normal,initial.normal);
  assert.deepEqual(after.events,[]);
});

async function wpfEdit(t,...flags){
  const file=fileURLToPath(new URL('./fixtures/maa-wpf.ps1',import.meta.url));
  const child=spawn(powershell,['-STA','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',file,...flags],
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
  const entries=view.structuredContent.elements.filter(item=>item.role==='Edit');
  const field=entries.find(item=>!item.is_read_only);
  assert.equal(field?.is_read_only,false);
  assert.equal(field.provider,'WPF');
  return {driver,lines,child,entries,field,id,guard,read};
}

test('WPF ValuePattern fills a covered text box without activating the owner',{skip,timeout:60000},async t=>{
  const {driver,lines,child,entries,field,id,guard,read}=await wpfEdit(t);
  const log=entries.find(item=>item.is_read_only);
  assert.ok(log?.actions.includes('scroll'));
  assert.ok(!log.can_page&&!log.actions.includes('set_value'));
  const inspect=fieldPage=>driver.call('get_window_state',{include_screenshot:false,allowRead:true,scanMore:true,fieldPage},
    id,guard,read,t.signal);
  const reader=result=>result.structuredContent.elements.find(item=>item.element_token===log.element_token);
  const offered=reader(await inspect());
  assert.ok(offered?.can_page&&!offered.text_range);
  assert.ok(!offered.plain_value&&!offered.page_value);
  const page=reader(await inspect({role:'Edit',caption:'',offset:0,limit:1,readKey:log.element_token}));
  assert.equal(page.page_value.replaceAll('\r\n','\n'),Array(120).fill('Demo log line 0042.').join('\n'));
  assert.ok(!page.plain_value&&!page.actions.includes('set_value'));
  assert.ok(field.actions.includes('set_value'));
  const applied=await driver.call('set_value',{element_token:field.element_token,value:'Maa 0042',delivery_mode:'background'},
    id,guard,read,t.signal);
  assert.equal(applied.structuredContent.effect,'confirmed');
  await assert.rejects(driver.call('set_value',{element_token:field.element_token,value:'blocked',delivery_mode:'background'},
    id,guard,read,t.signal),{code:'nonempty_document'});
  child.stdin.end('finish\n');
  assert.equal((await lines.next()).value,'verified');
});

test('a WPF provider timing out during TextChanged is not a failed precondition',{skip,timeout:60000},async t=>{
  const {driver,lines,child,field,id,guard,read}=await wpfEdit(t,'-SlowWrite');
  assert.ok(field.actions.includes('set_value'));
  await assert.rejects(driver.call('set_value',{element_token:field.element_token,value:'Maa 0042',delivery_mode:'background'},
    id,guard,read,t.signal),{code:'write_unverified'});
  child.stdin.end('finish\n');
  // This independent receiver verifies exactly one change and no activation.
  assert.equal((await lines.next()).value,'verified');
});

test('covered WPF grid rechecks cells before selecting a column and never focuses the table',{skip,timeout:60000},async t=>{
  const file=fileURLToPath(new URL('./fixtures/maa-wpf.ps1',import.meta.url));
  const child=spawn(powershell,['-STA','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',file,'-Table'],
    {windowsHide:true,stdio:['pipe','pipe','inherit']});
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const driver=windowsDriver(root,driverFiles(root));
  t.after(async()=>{try{await driver.dispose();}finally{if(!child.stdin.writableEnded)child.stdin.end();}});
  const hwnd=Number((await lines.next()).value);
  assert.ok(Number.isSafeInteger(hwnd)&&hwnd>0);
  const read=()=>driver.native('read',{hwnd});
  const id=await read();
  assert.equal(id.pid,child.pid);
  const call=(op,args)=>driver.call(op,args,id,()=>t.signal.throwIfAborted(),read,t.signal);
  const scan=async allowRead=>(await call('get_window_state',{include_screenshot:false,allowRead})).structuredContent.elements;
  const select=row=>call('click',{element_token:row.element_token,delivery_mode:'background',optionIndex:2,allowRead:true});
  const third=async()=> (await scan(true)).find(x=>x.report?.number===3);
  assert.doesNotMatch(JSON.stringify(await scan(false)),/Harbor|Same|Status=open/);
  const previous=await third();
  assert.equal(previous.report.detail,'Code=Same · Place=Harbor 2 · Status=open');
  child.stdin.write('change\n');
  assert.equal((await lines.next()).value,'changed');
  await assert.rejects(select(previous),{code:'control_changed'});
  const current=await third();
  assert.equal(current.report.detail,'Code=Same · Place=Harbor 2 · Status=done');
  assert.ok(current.options.every(c=>!c.selected));
  assert.equal((await select(current)).structuredContent.effect,'confirmed');
  assert.deepEqual((await third()).options.map(c=>c.selected),[false,false,true]);
  child.stdin.end('finish\n');
  assert.equal((await lines.next()).value,'verified');
});

const electronOptions={skip:skip||!process.env.STARPORT_MAA_TEST_ELECTRON,timeout:75000};
async function electronFixture(t,...flags){
  const {mkdtemp,rm,realpath,writeFile}=await import('node:fs/promises');
  const {join}=await import('node:path');
  const {tmpdir}=await import('node:os');
  const file=fileURLToPath(new URL('./fixtures/maa-electron.cjs',import.meta.url));
  const profile=await mkdtemp(join(tmpdir(),'starport-maa-electron-'));
  const actual=await realpath(profile);
  const child=spawn(process.env.STARPORT_MAA_TEST_ELECTRON,[file,...flags],{
    windowsHide:true,stdio:['ignore','pipe','inherit'],env:{...process.env,STARPORT_TEST_PROFILE:profile},
  });
  const done=new Promise(resolve=>child.once('close',resolve));
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const driver=windowsDriver(root,driverFiles(root));
  t.after(async()=>{
    try{await driver.dispose();}
    finally{
      if(child.exitCode===null&&await realpath(profile)===actual)await writeFile(join(profile,'finish.test'),'',{flag:'a'});
      if(!await Promise.race([done.then(()=>true),delay(2000,false,{ref:false})]))child.kill();
      await done;
      if(await realpath(profile)===actual)await rm(profile,{recursive:true,force:true,maxRetries:5});
    }
  });
  const offsets=[],inputs=[];
  let restores;
  const signal=name=>writeFile(join(profile,name+'.test'),'',{flag:'wx'});
  async function receive(key){
    for(;;){
      const {done,value}=await lines.next();
      assert.ok(!done,'Electron fixture ended unexpectedly');
      if(!value.startsWith('Fixture '))continue;
      const row=JSON.parse(value.slice(8));
      if('input'in row)inputs.push(row.input);
      if('restores'in row)restores=row.restores;
      if('offset'in row)offsets.push(row.offset);
      if(key in row)return row[key];
    }
  }
  const hwnd=await receive('hwnd');
  const read=()=>driver.native('read',{hwnd});
  let id=await read();
  assert.equal(id.pid,child.pid);
  const call=(op,args)=>driver.call(op,args,id,()=>t.signal.throwIfAborted(),read,t.signal);
  async function finish(){
    await signal('finish');
    assert.equal(await receive('activated'),false);
    assert.equal(restores,0);
  }
  async function minimize(){
    // BrowserWindow.minimize() can activate the cover. Isolate setup from
    // the driver using SW_SHOWMINNOACTIVE on this fixture HWND only.
    const setup=spawn('python',['-c',[
      'import sys,win32gui as w,win32process as p',
      'h,pid=map(int,sys.argv[1:])',
      "if p.GetWindowThreadProcessId(h)[1]!=pid or w.GetWindowText(h)!='Maa Electron scroll':sys.exit(1)",
      'w.ShowWindow(h,7)',
    ].join('\n'),String(hwnd),String(child.pid)],{windowsHide:true,stdio:'inherit'});
    assert.equal(await new Promise((resolve,reject)=>setup.once('error',reject).once('exit',resolve)),0);
    assert.equal(await receive('minimized'),true);
    await delay(280);
    id=await read();
    assert.equal(id.pid,child.pid);
    assert.equal(id.minimized,true);
  }
  return {call,read,receive,finish,minimize,offsets,inputs};
}

test('covered Electron waits for every scroll tick before observing and reversing direction',electronOptions,async t=>{
  const {call,finish,offsets}=await electronFixture(t);
  const scan=async()=>{
    const state=await call('get_window_state',{include_screenshot:false});
    const list=state.structuredContent.elements.find(item=>item.role==='List'&&item.vertical);
    assert.equal(list?.provider,'Chrome');
    return list;
  };
  let list=await scan();
  assert.equal(list.vertical.percent,0);
  let step;
  for(const [steps,count] of [[-1,1],[-2,3],[2,1],[1,0],[-5,5],[5,0]]){
    const result=await call('scroll',{element_token:list.element_token,verticalStamp:list.vertical.stamp,steps,delivery_mode:'background'});
    assert.equal(result.structuredContent.effect,'confirmed');
    list=await scan();
    step??=list.vertical.percent;
    assert.ok(step>0&&Math.abs(list.vertical.percent-count*step)<0.001);
  }
  // Renderer events may coalesce. The end position must still be zero.
  await delay(500);
  await finish();
  assert.ok(offsets.length>=3&&offsets[0]>0&&Math.max(...offsets)===5*offsets[0],JSON.stringify(offsets));
  assert.equal(offsets.at(-1),0);
});

test('minimized Electron verifies renderer responses before each action without an app heartbeat',electronOptions,async t=>{
  const {call,read,receive,finish,minimize,inputs}=await electronFixture(t,'--test-iconic-ui');
  async function scan(){
    const {structuredContent:state}=await call('get_window_state',{include_screenshot:false});
    const field=state.elements.find(e=>e.role==='Edit'&&e.actions.includes('set_value'));
    const buttons=state.elements.filter(e=>e.role==='Button');
    const list=state.elements.find(e=>e.role==='List'&&e.vertical);
    assert.ok(state.semantic_scope&&list&&buttons.length===2&&field?.provider==='Chrome');
    return {field,buttons,list};
  }
  const act=(name,item,options={})=>call(name,{delivery_mode:'background',element_token:item.element_token,...options});
  await scan();
  await minimize();
  const first=await scan();
  assert.equal(first.list.vertical.percent,0);
  const written=await act('set_value',first.field,{value:'Maa 文字 42'});
  assert.equal(written.structuredContent.effect,'confirmed');
  assert.equal(await receive('input'),'Maa 文字 42');
  const {list}=await scan();
  await act('scroll',list,{steps:-2,verticalStamp:list.vertical.stamp});
  const [visibility,y]=await receive('top');
  assert.equal(visibility,'hidden');
  assert.ok(y>0&&(await scan()).list.vertical.percent>0);
  const {field,buttons}=await scan();
  await act('click',buttons[0]);
  assert.equal(await receive('updated'),true);
  await assert.rejects(act('set_value',field,{editMode:'replace',expected:'Maa 文字 42',value:'blocked',allowEdit:true}),
    e=>e.code==='text_changed');
  await act('click',(await scan()).buttons[1]);
  assert.equal(await receive('busy'),true);
  await assert.rejects(scan(),e=>e.code==='minimized_stale');
  assert.equal(await receive('resumed'),true);
  assert.ok((await scan()).field);
  assert.equal((await read()).minimized,true);
  await finish();
  assert.deepEqual(inputs,['Maa 文字 42']);
});

test('minimized Electron with a client title bar keeps its bottom field and matches normal layout',electronOptions,async t=>{
  const {call,read,receive,finish,minimize,inputs}=await electronFixture(t,'--test-iconic-ui','--test-client-title');
  async function scan(){
    const {structuredContent:state}=await call('get_window_state',{include_screenshot:false});
    const field=state.elements.find(e=>e.role==='Edit'&&e.actions.includes('set_value'));
    assert.ok(state.semantic_scope&&field?.provider==='Chrome');
    assert.equal(state.screenshot_height,state.window_bounds.height);
    return {field,height:state.window_bounds.height,rename:state.elements.find(e=>e.label==='Update')};
  }
  const normal=await scan();
  await minimize();
  const hidden=await scan();
  assert.equal(hidden.height,normal.height);
  const write=await call('set_value',{element_token:hidden.field.element_token,delivery_mode:'background',value:'末行'});
  assert.equal(write.structuredContent.effect,'confirmed');
  assert.equal(await receive('input'),'末行');
  const filled=await scan();
  assert.notEqual(filled.field.element_token,hidden.field.element_token);
  const readback=async(item,confirmField)=>call('get_window_state',{
    include_screenshot:false,runtimeId:item.element_token,confirmField});
  const prior=await readback(hidden.field,true);
  assert.equal(prior.readback,'末行');
  const stale=e=>e.code==='control_changed';
  await assert.rejects(readback(hidden.field,false),stale);
  const edit=item=>call('set_value',{element_token:item.element_token,delivery_mode:'background',allowEdit:true,
    editMode:'replace',expected:'末行',value:'blocked',confirmField:true});
  await assert.rejects(edit(hidden.field),stale);
  await call('click',{delivery_mode:'background',element_token:filled.rename.element_token});
  assert.equal(await receive('updated'),true);
  await assert.rejects(readback(filled.field,true),stale);
  await assert.rejects(edit(filled.field),stale);
  assert.equal((await readback((await scan()).field,false)).readback,'末行');
  assert.equal((await read()).minimized,true);
  await finish();
  assert.deepEqual(inputs,['末行']);
});
