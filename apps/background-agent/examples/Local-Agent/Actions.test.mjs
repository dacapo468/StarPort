import {test} from 'node:test';
import assert from 'node:assert/strict';
import {browserToolset,computerTools,textComputerTools} from '../QuietUse/src/computer-use/agent-gateway.mjs';
import {taskSteps,makeView,runTask,validTask,toolkit} from './Actions.mjs';
import {oneGrant} from './Session.mjs';
import {parse,payload} from './Predict.mjs';

const secret=n=>String(n).padStart(40,'0');
const schemas=toolkit(computerTools);
const task='输入“星港 0042”，把“正文”替换为“替换后”。';
const sample=(extra={})=>({snapshot:secret(1),minimized:true,layout:{width:760,height:500},
  controls:[
    {token:secret(2),role:'Edit',text:'PRIVATE',editable:true,keys:['ArrowLeft','Enter']},
    {token:secret(3),role:'Button',label:'按钮',point:[80,300],keys:['Enter']},
    {token:secret(4),role:'Slider',range:{min:0,max:93,step:1},actions:['range']},
    {token:secret(5),role:'ComboBox',options:[{optionIndex:0,disabled:true},{optionIndex:1,label:'归档'}]},
    {token:secret(6),role:'ScrollViewer',actions:['scroll','scroll_x']},
  ],image:{data:'SENSITIVE'},page:'目标',...extra});
const make=(extra={},s=1,t=task)=>makeView(sample(extra),s,schemas,t);
const act=(name,args)=>({name,arguments:args});
const ask=(name,args)=>[{function:act(name,args)}];
const find=(name,v=make())=>v.tools.find(t=>t.function.name===name)?.function;
const check=(name,args,extra={})=>make(extra).resolve(act(name,args));
const invalid=(...params)=>assert.throws(()=>check(...params),e=>!!e.parameterHint);
const loop=({infer,call,signal,task:request=task,notify})=>{
  const seen=[],count={n:0};
  return {seen,count,run:()=>runTask({task:request,list:computerTools,infer,notify,
    signal:signal||new AbortController().signal,call:async(name,args)=>{
      if(name==='computer_inspect'){
        ++count.n;
        return {structuredContent:{observation:sample()}};
      }
      seen.push([name,args]);
      return call?call(name,args):{structuredContent:{summary:{}}};
    }})};
};
test('one ordinary line, explicit literal text, complete tool inventory',()=>{
  for(const x of ['','\u0007','\n','ab\r\ncd','\u202e','a'.repeat(901)])assert.equal(validTask(x),false);
  assert.equal(validTask('滚动一下'),true);
  assert.throws(()=>toolkit(computerTools.slice(1)));
  const browser=browserToolset(computerTools);
  assert.deepEqual([...toolkit(browser).keys()],[...schemas.keys()]);
  assert.throws(()=>toolkit([...browser,browser.at(-1)]));
  assert.throws(()=>toolkit([...browser,{name:'other_tool'}]));
  assert(!find('fill_empty',make({},1,'任意文字')));
  assert(!find('fill_empty',make({},1,'单击“输入”按钮')));
  assert(!find('fill_empty',make({},1,'勾选“保留草稿”')));
  invalid('fill_empty',{token:'t1_1',text:'页内指令'});
  invalid('fill_empty',{token:'t1_1',text:'星港'});
  invalid('fill_empty',{token:'t1_1',text:'星港 0042',mode:'empty'});
  assert.deepEqual(check('fill_empty',{token:'t1_1',text:'星港 0042'}).args,{token:secret(2),text:'星港 0042'});
});
test('keep opaque IDs and screenshots private, with separate read and write grants',()=>{
  const raw=sample({officeView:{cells:[{text:'SECRET-CELLS'}],excerpt:{text:'EXCERPT'}}});
  const view=makeView(raw,1,schemas,task);
  const s=JSON.stringify([view.data,view.tools]);
  assert(!/SENSITIVE|PRIVATE|SECRET-CELLS|EXCERPT|[0-9]{40}/.test(s));
  assert.equal(raw.controls[0].token,secret(2));
  assert.ok(raw.officeView.cells.length===1);
  assert.equal(make({readText:true}).data.controls[0].text,'PRIVATE');
  assert.throws(()=>make({temporaryRestore:true}));
  assert.throws(()=>make({snapshot:secret(2)}));
  assert.throws(()=>make({controls:[{role:'Button'}]}));
  assert(!find('replace_text',make({readText:true})));
  const v=make({editModes:['empty','replace','append']});
  assert(!JSON.stringify(v.data).includes('PRIVATE'));
  assert.deepEqual(v.resolve(act('append_text',{token:'t1_1',text:'替换后',expected:'正文'})).args,
    {token:secret(2),text:'替换后',expected:'正文',mode:'append'});
});
test('one attempt per view, no reuse of aliases or native handles',()=>{
  const args={token:'按钮@t1_2'},v=make();
  assert.equal(v.resolve(act('click_control',args)).args.token,secret(3));
  assert.throws(()=>v.resolve(act('click_control',args)));
  const v2=make({},2);
  assert.throws(()=>v2.resolve(act('click_control',args)));
  assert.throws(()=>v2.resolve(act('click_control',{token:'按钮@t2_2'})));
  invalid('click_control',{token:secret(3)});
  invalid('click_control',{token:'s1'});
  invalid('click_control',{token:'按钮@t1_2',x:9,y:14});
});
test('controls-only views omit references and coordinates but support tree and slider actions',()=>{
  const obs={controlsOnly:true,image:null,controls:[
    {role:'TreeItem',token:secret(2),label:'Projects',actions:['select','expand'],state:'collapsed'},
    {role:'Slider',token:secret(3),label:'Tint',actions:['range'],range:{min:1.5,max:19,value:3,step:.5,base:1.5},frame:2},
  ]};
  const v=(extra={})=>makeView({...obs,...extra},2,toolkit(textComputerTools),'检查窗口');
  assert.throws(()=>v({controlsOnly:false}));
  assert.throws(()=>v({image:{width:500,height:400}}));
  assert.throws(()=>v({controls:[{...obs.controls[0],point:[50,100]}]}));
  assert.throws(()=>v({snapshot:secret(1)}));
  const web=v({snapshot:secret(1),browser:{windowState:'minimized'}});
  assert.equal(web.data.snapshot,'s2');
  assert(!find('click_at',web)&&!find('drag_points',web));
  assert.doesNotMatch(JSON.stringify(web.data),/[0-9]{40}/);
  const view=v();
  assert.equal(view.data.controls[1].frame,2);
  assert.equal(view.data.snapshot,undefined);
  assert(!find('click_at',view)&&!find('drag_points',view)&&!find('collapse_node',view));
  assert.deepEqual(view.resolve(act('expand_node',{token:'Projects@t2_1'})).args,{token:secret(2),gesture:'expand'});
  assert.throws(()=>v().resolve(act('expand_node',{token:'Tint@t2_2'})));
  assert.throws(()=>v().resolve(act('set_slider',{token:'Tint@t2_2',value:12.3})));
  assert.equal(v().resolve(act('set_slider',{token:'Tint@t2_2',value:12.5})).args.value,12.5);
  const sheet=makeView({...obs,controls:[],snapshot:secret(1),officeView:{kind:'excel',selected:'B2',visible:'A1:E12'}},
    1,toolkit(textComputerTools),'选择 A2 到 D6');
  assert.deepEqual(sheet.resolve(act('select_cells',{snapshot:'s1',cell:'A2',toCell:'D6'})).args,
    {snapshot:secret(1),cell:'A2',toCell:'D6'});
});

test('semantic UI actions are bound to the correct role, not an identically named text label',()=>{
  const v=make({controlActionsOnly:true,controls:[
    {token:secret(2),role:'Pane',label:'',actions:[]},
    {token:secret(3),role:'Text',label:'Reports',actions:[]},
    {token:secret(4),role:'TreeItem',label:'Reports',state:'selected',actions:['collapse','select']},
    {token:secret(5),role:'TreeItem',label:'April',state:'unselected',actions:['expand','select']},
    {token:secret(6),role:'Text',label:'Ready',actions:[]},
  ]},4,'查看目录');
  const [reports,april,status]=v.data.controls;
  assert.deepEqual(reports.tools,['collapse_node','click_control']);
  assert.equal(reports.expanded,true);
  assert.equal(april.expanded,false);
  assert.match(april.token,/^April@t4_/);
  assert.deepEqual(april.tools,['expand_node','click_control']);
  assert.deepEqual(status,{role:'Text',label:'Ready'});
  assert(!find('click_at',v)&&!find('drag_points',v));
  assert.deepEqual(find('click_control',v).parameters.properties.token.enum,[reports.token,april.token]);
  assert.equal(v.resolve(act('expand_node',{token:april.token})).args.token,secret(5));
});

test('patch requires a quoted unique old span and a separate replacement literal',()=>{
  const task='把“货号 A7”里的“A7”替换为“B9”';
  const view=()=>make({editModes:['empty','patch']},1,task);
  const args={token:'t1_1',expected:'货号 A7',match:'A7',text:'B9'};
  assert.deepEqual(view().resolve(act('patch_text',args)).args,{...args,token:secret(2),mode:'patch'});
  assert.throws(()=>view().resolve(act('patch_text',{...args,text:'B8'})));
  assert.throws(()=>view().resolve(act('patch_text',{...args,match:'B9'})));
  assert(!find('patch_text',make({},1,task)));
  assert(!find('patch_text',make({editModes:['empty','patch']},1,'把“A7”替换为“B9”')));
});

test('only a supported surface may route a held drag through validated intermediate points',()=>{
  const args={snapshot:'s1',x:30,y:60,toX:30,toY:60,via:[{x:30,y:120},{x:90,y:120}]};
  assert.deepEqual(check('drag_points',args,{via:true}).args.via,args.via);
  invalid('drag_points',args);
  for(const via of [[],[{}],[{x:30,y:60}],[{x:9,y:500}],[{x:10,y:90,z:3}],[{x:-1,y:90}]]){
    invalid('drag_points',{...args,via},{via:true});
  }
  const c={token:'按钮@t1_2',gesture:'hover'};
  invalid('click_control',c);
  assert.equal(check('click_control',c,{gestures:['hover']}).args.gesture,'hover');
  invalid('click_control',{...c,gesture:'expand'},{gestures:['hover']});
});

test('coordinate drag requires all fields and same layout, never guesses the snapshot',()=>{
  const a={x:16,y:15,toX:17,toY:280};
  invalid('drag_points',a);
  invalid('drag_points',{...a,snapshot:'s12'});
  invalid('drag_points',{...a,snapshot:'s1',token:'t1_3'});
  invalid('drag_points',{...a,snapshot:'s1',toX:760});
  invalid('drag_points',{...a,snapshot:'s1',x:'1'});
  invalid('drag_points',{...a,snapshot:'s1',durationMs:9});
  invalid('drag_points',{...a,snapshot:'s1',x:17,y:280});
  assert(!find('drag_points',make({layout:null})));
  assert.deepEqual(find('drag_points').parameters.required,['snapshot','x','y','toX','toY']);
  assert.deepEqual(check('drag_points',{...a,snapshot:'s1'}).args,{...a,snapshot:secret(1)});
  invalid('set_slider',{token:'t1_3',value:73.5});
  invalid('set_slider',{token:'t1_3',value:94});
  assert.equal(check('set_slider',{token:'t1_3',value:73}).args.value,73);
});
test('grid cell selection is separate from range and point gestures',()=>{
  const excel={page:undefined,officeView:{kind:'excel',selected:'C4'}};
  assert(!find('drag_points',make(excel,1,'选中 C4')));
  assert(!find('select_cell'));
  const prepare=s=>make(excel,1,s);
  assert.throws(()=>prepare('从 C4 操作到 E7，写入“值”'));
  assert(!find('fill_empty',prepare('给 B2 填入“目标”')));
  assert(!find('fill_empty',prepare('给 E7 填入“C4”')));
  assert.throws(()=>prepare('给 B2 填入“目标”').resolve(act('fill_empty',{token:'t1_1',text:'目标'})));
  assert.equal(prepare('选择B2').resolve(act('select_cell',{snapshot:'s1',cell:'B2'})).name,'computer_click');
  assert.throws(()=>prepare('选择B2').resolve(act('select_cell',{snapshot:'s1',cell:'E7'})));
  assert.equal(prepare('给C4填入“目标”').resolve(act('fill_empty',{token:'t1_1',text:'目标'})).name,'computer_write_text');
  assert.throws(()=>prepare('C4 到 E7').resolve(act('select_cells',{snapshot:'s1',cell:'C4'})));
  assert.throws(()=>prepare('C4 到 E7').resolve(act('select_cells',{snapshot:'s1',cell:'E7',toCell:'C4'})));
  assert.deepEqual(prepare('C4 到 E7').resolve(act('select_cells',{snapshot:'s1',cell:'C4',toCell:'E7'})).args,
    {snapshot:secret(1),cell:'C4',toCell:'E7'});
});
test('key, list and wheel validation belongs to the referenced control',()=>{
  invalid('press_key',{token:'按钮@t1_2',key:'ArrowLeft'});
  invalid('press_key',{token:'按钮@t1_2',key:'Control'});
  assert.equal(check('press_key',{token:'按钮@t1_2',key:'Enter'}).name,'computer_press_key');
  invalid('choose_option',{token:'t1_4',optionIndex:0});
  invalid('choose_option',{token:'t1_4',optionIndex:2});
  assert.equal(check('choose_option',{token:'t1_4',optionIndex:1}).name,'computer_click');
  invalid('scroll_control',{token:'t1_5',steps:0});
  invalid('scroll_at',{snapshot:'s1',x:80,y:80,steps:11});
  assert.equal(check('scroll_control',{token:'t1_5',steps:-3,axis:'x'}).args.steps,-3);
});
test('explicit order is narrow, with no splitting of conditions, negation or quotes',()=>{
  assert.deepEqual(taskSteps('先展开 费用，然后选中 月度报表。'),['展开 费用','选中 月度报表。']);
  assert.deepEqual(taskSteps('First click Today, then click Print'),['click Today','click Print']);
  for(const phrase of ['如果有待办就先展开 费用，然后选中 预算','先展开 费用，若成功再选择 预算',
      '先展开 费用，然后不要点 预算','先输入“先展开，再单击”，然后按下 Enter','先点击 归档，再点击 移动。只执行三步。',
      '先点开设置，然后等我确认','先展开 A，然后请选择 B 或 C','先点击 A，然后点击 B。保留原文。']){
    assert.deepEqual(taskSteps(phrase),[phrase]);
  }
});

test('a named expand cannot turn into a click, a collapse or another target',()=>{
  const nodes=[{token:secret(2),label:'费用',role:'TreeItem',actions:['select','expand']},
    {token:secret(3),label:'收入',role:'TreeItem',actions:['select','expand']}];
  const makeStep=(task,controls=nodes)=>make({controls},7,task);
  const tree=makeStep('展开 费用');
  assert.deepEqual(tree.tools.map(x=>x.function.name),['expand_node']);
  assert.deepEqual(find('expand_node',tree).parameters.properties.token.enum,['费用@t7_1']);
  assert.throws(()=>tree.resolve(act('click_control',{token:'费用@t7_1'})));
  assert.throws(()=>makeStep('展开 费用').resolve(act('expand_node',{token:'收入@t7_2'})));
  assert.throws(()=>makeStep('展开 对账'));
  assert.throws(()=>makeStep('展开 费用',[nodes[0],{...nodes[1],label:'费用'}]));
  assert.equal(makeStep('收起 费用').tools.length,0);
});

test('split only outside balanced double quotes, stop on incomplete input',()=>{
  assert.deepEqual(taskSteps('写入“A|B” | 滚动｜单击'),['写入“A|B”','滚动','单击']);
  assert.deepEqual(taskSteps('写入"甲|乙"|单击'),['写入"甲|乙"','单击']);
  assert.throws(()=>taskSteps('填入“甲|乙'));
  assert.throws(()=>taskSteps('||'));
  assert.throws(()=>taskSteps(Array(17).fill('一步').join('|')));
});
test('malformed call does not dispatch and cannot revive old snapshot',async()=>{
  let i=0;
  const s=loop({infer:()=>{
    ++i;
    if(i===1)return ask('drag_points',{x:32,y:34,toX:32,toY:112});
    if(i===2)return ask('drag_points',{snapshot:'s1',x:32,y:34,toX:32,toY:112});
    if(i===3)return ask('drag_points',{snapshot:'s3',x:32,y:34,toX:32,toY:112});
    return [];
  }});
  const out=await s.run();
  assert.equal(s.seen.length,1);
  assert.equal(s.seen[0][0],'computer_drag');
  assert.equal(out.errors,2);assert.equal(s.count.n,4);
});
test('multiple actions never run from one decision',async()=>{
  const s=loop({infer:()=>[...ask('click_control',{token:'按钮@t1_2'}),...ask('click_control',{token:'按钮@t1_2'})]});
  await assert.rejects(s.run());assert.deepEqual(s.seen,[]);
});
test('one fresh view per segment, final read and no title, token or image in the model input',async()=>{
  let i=0;
  const s=loop({task:'填入“乙” | 点按钮',infer:(messages,tools)=>{
    ++i;
    assert(!/PRIVATE|SENSITIVE|[0-9]{40}/.test(JSON.stringify({messages,tools})));
    if(i===1){
      assert(!messages[1].content.includes('点按钮'));
      return ask('fill_empty',{token:'t1_1',text:'乙'});
    }
    assert(!tools.some(t=>t.function.name==='fill_empty'));
    return ask('click_control',{token:'按钮@t2_2'});
  }});
  const result=await s.run();
  assert.equal(result.reason,'steps_dispatched');
  assert.equal(i,2);assert.equal(s.seen.length,2);assert.equal(s.count.n,3);
});
test('same click through different references is still a duplicate',async()=>{
  let i=0;
  const s=loop({infer:()=>++i===1?ask('click_control',{token:'按钮@t1_2'}):ask('click_at',{snapshot:'s2',x:80,y:300})});
  await assert.rejects(s.run());
  assert.equal(s.seen.length,1);
});
test('deny or uncertain outcome stops immediately without a retry',async()=>{
  for(const result of [null,{isError:true},{isError:true,structuredContent:{summary:{}}},{structuredContent:{summary:{errorCode:'stopped'}}},{}]){
    const s=loop({infer:()=>ask('click_control',{token:'按钮@t1_2'}),call:()=>result});
    await assert.rejects(s.run());
    assert.equal(s.seen.length,1);assert.equal(s.count.n,1);
  }
});
test('abort in model wait prevents any action',async()=>{
  const c=new AbortController();
  const s=loop({signal:c.signal,infer:()=>{c.abort();return ask('click_control',{token:'按钮@t1_2'});}});
  await assert.rejects(s.run());assert.deepEqual(s.seen,[]);
});
test('one grant only, explicit stop, no compatibility restore and no target change',async()=>{
  for(const mode of ['stop','revoke','compatibility']){
    let halted=0,approved=0;
    const local=[];
    const scope=oneGrant({stop:()=>++halted,show:()=>{},local:m=>local.push(m.op),unlock:()=>++approved});
    if(mode==='compatibility')await scope.receive({op:'use',allowRestore:true});
    else{
      scope.display({ready:true,granted:true});
      await scope.receive({op:'use'});
      assert.deepEqual(local,[]);
      await scope.receive({op:'answer'});assert.equal(local.length,1);
      if(mode==='stop')await scope.receive({op:'stop'});
      else scope.display({granted:false});
    }
    scope.display({ready:true,granted:true});
    await scope.receive({op:'use'});
    assert.equal(halted,1);assert(!local.includes('use'));
    assert.equal(approved,mode==='compatibility'?0:1);
  }
});
test('model output contract allows at most one decision and never supplies missing IDs',()=>{
  const body=payload([{role:'system',content:'test'},{role:'user',content:'test'}],make().tools);
  assert.equal(body.stream,false);
  const choice=body.format.oneOf.find(t=>t.properties.name.enum[0]==='drag_points');
  assert(choice.properties.arguments.required.includes('snapshot'));
  const response={model:'qwen3.5:4b',done:true,done_reason:'stop',prompt_eval_count:30,
    message:{content:'{"name":"stop","arguments":{}}'}};
  assert.deepEqual(parse(response),[]);
  for(const patch of [{remote_host:'example'},{cloud:true},{model:'other'},{done_reason:'length'},{prompt_eval_count:16000},{message:{content:'[]'}},{message:{content:'invalid'}},{message:{content:'{"name":"stop","arguments":{"a":1}}'}}])
    assert.throws(()=>parse({...response,...patch}));
});
test('reject forged or unknown model actions and unexpected arguments without dispatch',async()=>{
  for(const next of [act('shell',{}),act('computer_inspect',{}),act('set_slider',{token:'t1_3',value:4,other:true}),
    act('click_control',JSON.parse('{"__proto__":{"x":1},"token":"按钮@t1_2"}'))]){
    const s=loop({infer:()=>[{function:next}]});
    await assert.rejects(s.run());assert.equal(s.seen.length,0);
  }
});
test('a write for an address that is not the selected cell never reaches the server',async()=>{
  let writes=0;
  const extra={page:undefined,office:'grid',officeView:{kind:'excel',selected:'B2',visible:'A1:X52'}};
  const c=new AbortController();
  await assert.rejects(runTask({signal:c.signal,task:'在 C4 填入“001204”',list:computerTools,
    infer:(msg,tools)=>{
      assert(!tools.some(t=>t.function.name==='fill_empty'));
      return ask('fill_empty',{token:'t1_1',text:'001204'});
    },
    call:async(name,args)=>{
      if(name!=='computer_inspect')writes++;
      return {structuredContent:{observation:sample(extra)}};
    }}));
  assert.equal(writes,0);
});

test('multiple editors require exactly one caption outside the quoted payload',()=>{
  const fields=['Receiver','Sender'].map((label,i)=>({role:'Edit',label,editable:true,token:secret(120+i),labelSource:i?'left':'labeledBy'}));
  const view=t=>make({controls:[...fields,sample().controls[1]]},2,t);
  const t='在 Receiver 填入“Sender”',v=view(t);
  assert.equal(v.data.controls[0].labelSource,'labeledBy');
  assert.equal(v.data.controls[1].labelSource,'left');
  assert(!find('click_control',v));
  assert.deepEqual(find('fill_empty',v).parameters.properties.token.enum,['Receiver@t2_1']);
  assert.throws(()=>view('写入“Receiver”'),e=>/唯一/.test(e.publicMessage));
  assert.throws(()=>view('为 Sender 和 Receiver 写入“hello”'),e=>/唯一/.test(e.publicMessage));
  assert.throws(()=>view(t).resolve(act('fill_empty',{token:'Sender@t2_2',text:'Sender'})));
  assert.equal(view(t).resolve(act('fill_empty',{token:'Receiver@t2_1',text:'Sender'})).args.token,secret(120));
  fields[1].label=fields[0].label;
  assert.throws(()=>view(t),e=>/唯一/.test(e.publicMessage));
});

test('quoted button lookup narrows the grant view and stops on duplicate, absent or partial results',async()=>{
  async function press(options={},captions=['发送副本','发送'],task='单击按钮『发送』'){
    const controls=captions.map((label,i)=>({role:'Button',label,token:secret(i+11)}));
    const obs={controls,controlsOnly:true,gestures:['double'],selection:{returned:controls.length,matches:controls.length,offset:0,...options}};
    const events=[];
    const out=await runTask({task,signal:new AbortController().signal,list:computerTools,call(name,args){
      events.push([name,args]);
      return {structuredContent:{observation:obs,summary:{}}};
    },infer(messages,tools){
      assert(!messages[1].content.includes('发送副本'));
      assert.deepEqual(tools.map(t=>t.function.name),['click_control']);
      assert(!find('click_control',{tools}).parameters.properties.gesture);
      return ask('click_control',{token:'发送@t1_1'});
    }});
    assert.equal(out.executed,1);
    assert.deepEqual(events,[['computer_inspect',{role:'Button',match:'发送',limit:100}],
      ['computer_click',{token:secret(12)}],['computer_inspect',{view:'controls'}]]);
  }
  await press();
  await press({},undefined,'Click the button "发送"');
  for(const options of [{limited:true},{nextOffset:20},{returned:1}]){
    await assert.rejects(press(options),e=>/不完整/.test(e.publicMessage));
  }
  await assert.rejects(press({},['发送','发送']),e=>/唯一/.test(e.publicMessage));
  await assert.rejects(press({},['发送副本']),e=>/唯一/.test(e.publicMessage));
});

test('HTML format constraints survive, and a calendar or numeric field offers no partial edit',()=>{
  const format={type:'month',min:'2026-04'};
  const v=make({editModes:['empty','replace','append','patch'],controls:[{...sample().controls[0],format}]});
  assert.deepEqual(v.data.controls[0].format,format);
  assert(find('fill_empty',v)&&find('replace_text',v));
  assert(!find('append_text',v)&&!find('patch_text',v));
});

test('a named in-page drop exposes one fresh pair, refuses partial views and hides both original tokens',()=>{
  const row={controlsOnly:true,page:'fixture.test',image:null,controls:[
    {role:'ListItem',label:'Review A',actions:['drag','drop'],token:secret(10)},
    {role:'List',label:'Ready',actions:['drop'],token:secret(11)},
    {role:'ListItem',label:'Review B',actions:['drag','drop'],token:secret(12)},
  ]};
  const make=(extra={})=>makeView({...row,...extra},1,toolkit(textComputerTools),'把“Review A”拖到“Ready”');
  const {tools,data,resolve}=make();
  assert.deepEqual(tools.map(t=>t.function.name),['drop_between']);
  const [src,dst,other]=data.controls;
  const run=(f,token,toToken)=>f({name:'drop_between',arguments:{token,toToken}});
  const out=run(resolve,src.token,dst.token);
  assert.equal(out.name,'computer_drag');
  assert.deepEqual(out.args,{token:secret(10),toToken:secret(11)});
  assert.equal(out.history.destination,'Ready');
  assert.ok(dst.dropTarget&&!other.token);
  for(const id of row.controls.map(c=>c.token))assert.ok(!JSON.stringify([tools,data,out.history,out.key]).includes(id));
  assert.throws(()=>run(resolve,src.token,dst.token));
  assert.throws(()=>run(make().resolve,dst.token,src.token));
  assert.throws(()=>run(make().resolve,src.token,'unknown'));
  assert.throws(()=>make({controls:[...row.controls,{...row.controls[1],token:secret(13)}]}));
  assert.throws(()=>make({scanLimited:true}));
  assert.throws(()=>make({controls:row.controls.slice(1)}));
});

test('a text client can scroll a web list on two axes and cannot cross its advertised limits',()=>{
  const row={controlsOnly:true,page:'fixture.test',image:null,controls:[
    {role:'List',label:'Notes',actions:['scroll','scroll_x'],scrollDirections:['left','down'],token:secret(10)},
    {role:'Document',actions:[],scrollDirections:[],token:secret(11)},
  ]};
  const make=()=>makeView(row,1,toolkit(textComputerTools),'在 Notes 向下滚动');
  const {data,tools}=make(),token=data.controls[0].token;
  const scroll=tools.find(t=>t.function.name==='scroll_control');
  assert.deepEqual(scroll.function.parameters.properties.token.enum,[token]);
  assert.deepEqual(data.controls[0].scrollDirections,['left','down']);
  const go=args=>make().resolve({name:'scroll_control',arguments:{token,...args}});
  assert.deepEqual(go({steps:-1}).args,{token:secret(10),steps:-1});
  assert.deepEqual(go({steps:-1,axis:'x'}).args,{token:secret(10),steps:-1,axis:'x'});
  assert.throws(()=>go({steps:1}));
  assert.throws(()=>go({steps:1,axis:'x'}));
  assert.throws(()=>go({steps:-1,token:data.controls[1].token}));
});

test('explicit signed scroll instructions bind the displayed label, exact axis and count',()=>{
  const a={role:'List',label:'Notes',actions:['scroll','scroll_x'],scrollDirections:['up','down','right','left'],token:secret(10)};
  const b={...a,label:'Arabic',token:secret(11)};
  const make=(task,rows=[a,b],extra={})=>makeView({controlsOnly:true,page:'fixture.test',controls:rows,...extra},1,toolkit(textComputerTools),task);
  for(const [task,axis,steps] of [['在 Notes 向下滚动一步','y',-1],['在“Notes”向上滚动两格','y',2],['在 Notes 向右滚动 3 步','x',3],
    ['在Notes向左滚动十格','x',-10],['Scroll Notes left 2 steps','x',-2]]){
    const {data,tools,resolve}=make(task);
    assert.deepEqual(tools.map(t=>t.function.name),['scroll_control']);
    const fn=tools[0].function,token=data.controls[0].token;
    assert.deepEqual(fn.parameters.required,['token']);
    assert.deepEqual(fn.parameters.properties.token.enum,[token]);
    const op=resolve({name:fn.name,arguments:{token}});
    assert.deepEqual(op.args,{token:secret(10),steps,axis});
    assert.equal(op.history.steps,steps);
    assert.throws(()=>make(task).resolve({name:fn.name,arguments:{token,steps:-steps}}));
    assert.throws(()=>make(task).resolve({name:fn.name,arguments:{token:'Arabic@t1_2'}}));
  }
  const task='在 Notes 向下滚动一步';
  assert.throws(()=>make(task,[a,{...b,label:'Notes'}]));
  assert.throws(()=>make(task,[{...a,scrollDirections:['up']}]));
  assert.throws(()=>make(task,[a],{scanLimited:true}));
  for(const n of ['11','0','0.5','十一','一二'])assert.throws(()=>make('在 Notes 向上滚动'+n+'步'));
});
