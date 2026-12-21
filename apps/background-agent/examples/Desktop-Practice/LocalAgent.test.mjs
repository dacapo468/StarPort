import test from "node:test";
import assert from "node:assert/strict";
import {checkedView,play,practiceTools} from './LocalAgent.mjs';
import {computerTools} from '../BackgroundAgent/src/computer-use/agent-gateway.mjs';

const key="70bb3494ae567c24e129";
const nonce=()=>({minimized:true,temporaryRestore:false,layout:{width:940,height:622},snapshot:'server-view',
  controls:[{role:'Button',label:'练习-'+key+' 00000000 000 核对一次  已完成 0/8  最小化 0/8'},
    {role:'CheckBox',label:'保留草稿'},{role:'Edit',editable:true,text:'private-field-value'},
    {role:'Slider',label:'进度'},{role:'ComboBox',label:'存放位置'}].map((e,i)=>({...e,token:'server-id-'+i}))});
const tool=(name,args)=>[{function:{name:'computer_'+name,arguments:args}}];
const write=tool('write_text',{token:'t1',text:'星港 0042'});
const simulate=async(infer,call,note=()=>{})=>play({id:key,available:computerTools,infer,call,note});
const inspect=obs=>({structuredContent:{observation:obs}});

test('each view has a new typed mapping that cannot resolve stale or cross-kind references',()=>{
  const a=checkedView(nonce(),key,1),b=checkedView(nonce(),key,2);
  const encoded=JSON.stringify(a.data);
  for(const secret of ['server-view','server-id','private-field-value',key])assert.ok(!encoded.includes(secret));
  assert.deepEqual(a.resolveArgs({token:'t1'}),{token:'server-id-2'});
  assert.deepEqual(a.resolveArgs({snapshot:'s1',x:9}),{snapshot:'server-view',x:9});
  for(const args of [{token:'t1'},{snapshot:'s1'},{token:'s2'},{snapshot:'t6'},{token:'server-id-2'},{token:'missing'}]){
    assert.throws(()=>b.resolveArgs(args));
  }
});

test('refuse other windows, pre-filled sessions, changed layout, disabled minimization and unbound MCP before inference',async()=>{
  for(const change of [o=>o.page=true,o=>o.minimized=false,o=>o.temporaryRestore=true,o=>o.image='png',
    o=>o.controls[0].label=o.controls[0].label.replace(key,'a'.repeat(20)),o=>o.controls.pop(),
    o=>o.controls.push({...o.controls[0]}),o=>o.layout.width=941,o=>o.controls[2].editable=false,
    o=>o.controls[0].label=o.controls[0].label.replace('00000000','10000000').replaceAll('0/8','1/8')]){
    let asks=0;const ops=[];
    const obs=nonce();change(obs);
    await assert.rejects(simulate(async()=>{asks++;return write;},async name=>{ops.push(name);return inspect(obs)}));
    assert.equal(asks,0);assert.deepEqual(ops,['computer_inspect']);
  }
});

test('only offer action parameters supported by the practice target',()=>{
  const schemas=new Map(computerTools.map(t=>[t.name,practiceTools(t).parameters]));
  assert.deepEqual(Object.keys(schemas.get('computer_write_text').properties),['token','text']);
  assert.deepEqual(Object.keys(schemas.get('computer_click').properties),['token']);
  assert.ok(schemas.get('computer_scroll').required.includes('snapshot'));
  assert.ok(!schemas.get('computer_drag').properties.cell);
});

test('reject other tools, unexpected writes and stale references before dispatch',async()=>{
  for (const response of [[],[...write,...write],tool('authorize',{}),tool('write_text',{token:'t1',text:'other'}),
    tool('write_text',{token:'t1',mode:'replace',expected:'x',text:'星港 0042'}),
    tool('click',{token:'bad'}),tool('drag',{snapshot:'s25',x:7})]){
    const sent=[];
    await assert.rejects(simulate(async()=>response,async n=>{sent.push(n);return inspect(nonce())}));
    assert.deepEqual(sent,['computer_inspect']);
  }
});

test('stop after user rejection, uncertain dispatch, lost window or no observed change',async()=>{
  for(const status of ['approval_denied','write_unverified','authorization_revoked','connection_lost','unchanged']){
    const actions=[];
    await assert.rejects(simulate(async()=>write,async(name,p)=>{
      if(name==='computer_inspect')return inspect(nonce());
      actions.push(name);assert.deepEqual(p,{token:'server-id-2',text:'星港 0042'});
      if(status==='unchanged')return {};
      return {isError:true,structuredContent:{summary:{errorCode:status}}};
    }));
    assert.deepEqual(actions,['computer_write_text']);
  }
});

test('after invalid arguments the next decision uses a fresh view and is not an automatic replay',async()=>{
  let n=0;const ops=[];
  await assert.rejects(simulate(async(messages,offered)=>{
    assert.ok(offered.every(x=>x.function.name!=='computer_inspect'));
    if(n++===0)return tool('scroll',{x:333,steps:1});
    assert.ok(messages.at(-1).content.includes('s2'));
    return tool('click',{token:'t7'});
  },async (name,args)=>{
    ops.push(name);
    if(name==='computer_inspect')return inspect(nonce());
    if(name==='computer_click')assert.deepEqual(args,{token:'server-id-1'});
    return {isError:true,structuredContent:{summary:{errorCode:name==='computer_scroll'?'invalid_parameters':'approval_denied'}}};
  }));
  assert.deepEqual(ops,['computer_inspect','computer_scroll','computer_inspect','computer_click']);
});
