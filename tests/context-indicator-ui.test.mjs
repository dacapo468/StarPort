import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

function ui(api, providerId='codex'){
  const nodes={},all=node=>[node,...(node.children||[]).flatMap(all)];
  const el=(tag,props={},children=[])=>({tag,...props,children,style:{},classList:{toggle(){}},
    setAttribute(key,value){this[key]=value;},append(...values){this.children.push(...values);},replaceChildren(...values){this.children=values;},showModal(){this.open=true;},close(){this.open=false;}});
  nodes['#context-indicator']=el('button');nodes['#context-dialog']=el('dialog');let timer;
  const state={chat:null,workspace:'fictional-workspace',options:{model:'one'}};
  const tool={name:providerId};
  const translate=(value,args)=>args?value.replace(/\{(\w+)\}/g,(_,key)=>args[key]):value;
  const context=vm.createContext({state,opts:()=>state.options,currentId:()=>providerId,provider:()=>tool,currentProvider:()=>tool,
    isDraftModelReady:()=>!!state.options.model?.trim(),el,$:selector=>nodes[selector]||all(nodes['#context-dialog']).find(n=>'#'+n.id===selector),
    t:translate,i18n:{locale:'en'},StarportI18n:{locale:'en',t:translate},toast:()=>{},api,document:{hidden:false,
      createElementNS:(ns,tag)=>el(tag,{namespaceURI:ns})},setInterval:callback=>timer=callback});
  vm.runInContext(readFileSync(new URL('../public/prompt-cache.js',import.meta.url),'utf8'),context);
  vm.runInContext(readFileSync(new URL('../public/context.js',import.meta.url),'utf8'),context);
  return {state,nodes,all,context,tick:()=>timer(),binding:()=>JSON.stringify([providerId,state.workspace,false,state.options.model,''])};
}
const flush=()=>new Promise(resolve=>setImmediate(resolve));

test('built-in ACP providers wait for usage and custom providers appear once measured',async()=>{
  for(const id of ['antigravity','qwen','kimi','opencode','acp-fixture']){
    const f=ui(async()=>f.state.context,id);
    f.context.StarportContext.render();
    const button=f.nodes['#context-indicator'];
    assert.equal(button.hidden,id==='acp-fixture');
    f.state.chat={id:'sample',provider:id,workspace:f.state.workspace};
    f.state.context={binding:f.binding(),status:'ready',usedTokens:25,windowTokens:100,basis:'acp-usage'};
    f.context.StarportContext.render();
    assert.equal(button.hidden,false);
    button.onclick();await flush();
    const text=f.all(f.nodes['#context-dialog']).map(node=>node.text||'').join('\n');
    assert.match(text,/ACP 会话报告/);
    assert.doesNotMatch(text,/Codex 最近一次/);
  }
});
test('removing the draft model hides the indicator and closes its dialog', () => {
  const f = ui(async () => null, 'ollama');
  const button = f.nodes['#context-indicator'], dialog = f.nodes['#context-dialog'];
  assert.equal(button.hidden, false);
  button.onclick();
  assert.equal(dialog.open, true);
  f.state.options.model = '';
  f.context.StarportContext.render();
  assert.equal(button.hidden, true);
  assert.equal(dialog.open, false);
  button.onclick();
  assert.equal(dialog.open, false);
});

test('context details separate native usage, compaction and handoff, including with the previous backend',async()=>{
  let value,calls=[];const f=ui(async path=>{calls.push(path);return value;});
  f.state.chat={id:'fictional-chat',workspace:f.state.workspace};
  value={binding:f.binding(),status:'ready',usedTokens:203000,windowTokens:100000,percent:203,model:'test',
    modelWindowTokens:1000000,limits:{starportTokens:100000,modelWindowTokens:1000000,nativeAutoCompactTokens:300000,status:'ready'},limitSources:['starportTokens']};
  f.state.context=value;f.context.StarportContext.render();await flush();
  f.nodes['#context-indicator'].onclick();await flush();
  const text=f.all(f.nodes['#context-dialog']).map(n=>n.text||'').join('\n');
  assert.match(text,/模型窗口占用/);assert.match(text,/原工具自动压缩/);assert.match(text,/星港历史交接/);
  assert.match(text,/100,000 tokens/);assert.match(text,/1,000,000 tokens/);assert.match(text,/20.3%/);assert.doesNotMatch(text,/203%/);
  assert.ok(calls.some(p=>p.endsWith('refresh=1')));
  value={...value,windowTokens:50000,percent:406};f.tick();await flush();
  assert.equal(f.state.context.percent,406);assert.match(f.nodes['#context-indicator'].title,/20.3%/);
  assert.match(f.nodes['#context-indicator'].title,/1,000,000/);
  assert.ok(calls.at(-1).endsWith('refresh=1')); // Do not defer to a nearly-expired cache for another interval.
  const [svg] = f.nodes['#context-indicator'].children;
  assert.equal(svg.namespaceURI,'http://www.w3.org/2000/svg');
  assert.equal(svg.children[1]['stroke-dashoffset'],79.7);
  assert.match(f.nodes['#context-indicator'].title,/203,000 tokens/);
});

test('invalid native capacity shows diagnostics; missing capacity, zero and compacting remain distinct',async()=>{
  let value;const f=ui(async()=>value);f.state.chat={id:'fixture',workspace:f.state.workspace};
  const show=async data=>{value={binding:f.binding(),...data};f.state.context=value;f.context.StarportContext.render();await flush();};
  await show({status:'ready',usedTokens:250000,windowTokens:200000,percent:125});
  assert.match(f.nodes['#context-indicator'].title,/计量异常/);assert.doesNotMatch(f.nodes['#context-indicator'].title,/%/);
  const button=f.nodes['#context-indicator'];
  const progress=()=>button.children[0].children.find(node=>node.class==='context-ring-progress');
  assert.equal(progress(),undefined);
  assert.equal(button['data-level'],'danger');
  assert.equal(button['data-context-state'],'inconsistent');
  f.nodes['#context-indicator'].onclick();await flush();
  const text=f.all(f.nodes['#context-dialog']).map(n=>n.text||'').join('\n');
  assert.match(text,/250,000 tokens/);assert.match(text,/200,000 tokens/);assert.match(text,/暂不显示百分比/);
  await show({status:'ready',usedTokens:50000,windowTokens:200000,modelWindowTokens:null,limits:{starportTokens:200000,nativeAutoCompactTokens:300000}});
  assert.match(f.nodes['#context-indicator'].title,/50,000 tokens/);assert.doesNotMatch(f.nodes['#context-indicator'].title,/%/);
  assert.equal(button['data-context-state'],'used-only');
  assert.equal(progress(),undefined);
  await show({status:'ready',usedTokens:0,modelWindowTokens:1000000});assert.match(f.nodes['#context-indicator'].title,/0%/);
  assert.equal(progress()['stroke-dashoffset'],100);
  for(const [usedTokens,level] of [[74,'normal'],[75,'warning'],[89,'warning'],[90,'danger'],[100,'danger']]){
    await show({status:'ready',usedTokens,modelWindowTokens:100});
    assert.equal(button['data-level'],level);
    assert.equal(progress()['stroke-dashoffset'],100-usedTokens);
  }
  await show({status:'compacting',usedTokens:950000,modelWindowTokens:1000000});assert.match(f.nodes['#context-indicator'].title,/正在压缩/);
  assert.equal(button['data-context-state'],'compacting');
  assert.equal(progress(),undefined);
  await show({status:'waiting'});assert.match(f.nodes['#context-indicator'].title,/待获取/);
  assert.equal(button['data-context-state'],'waiting');
  assert.equal(progress(),undefined);
  assert.equal(f.nodes['#context-indicator'].hidden,false);
  await show({status:'unavailable'});assert.equal(f.nodes['#context-indicator'].hidden,true);assert.match(f.nodes['#context-indicator'].title,/暂不支持/);
});

test('a late limits reply cannot overwrite a different chat or model selection',async()=>{
  const pending=[];const f=ui(path=>new Promise(resolve=>pending.push({path,resolve})));
  f.state.chat={id:'first',workspace:f.state.workspace};f.context.StarportContext.render();await flush();
  const oldBinding=f.binding();f.state.options.model='two';f.context.StarportContext.render();await flush();
  pending[1].resolve({binding:f.binding(),status:'ready',usedTokens:10,windowTokens:100,percent:10});await flush();
  pending[0].resolve({binding:oldBinding,status:'ready',usedTokens:999,windowTokens:100,percent:999});await flush();
  assert.equal(f.state.context.percent,10);
  const request=f.context.StarportContext.refresh(true);await flush();f.state.chat={id:'second'};
  pending[2].resolve({binding:f.binding(),percent:777});await request;
  assert.equal(f.state.context.percent,10); // The next chat's view will fetch its own counters.
  pending.at(-1).resolve(null);await flush();
});

test('a slow refresh cannot roll back a more recent native usage event in the same chat',async()=>{
  let reply;const f=ui(()=>new Promise(resolve=>reply=resolve));
  f.state.chat={id:'fictional-chat',workspace:f.state.workspace};f.context.StarportContext.render();await flush();
  f.state.context={binding:f.binding(),status:'ready',usedTokens:200,windowTokens:1000,percent:20,updatedAt:'2026-01-01T00:00:02Z'};
  reply({binding:f.binding(),status:'ready',usedTokens:100,windowTokens:1000,percent:10,updatedAt:'2026-01-01T00:00:01Z'});await flush();
  assert.equal(f.state.context.usedTokens,200);
});

test('an unavailable native window can still show cache usage in the tooltip and dialog',async()=>{
  let value;const f=ui(async()=>value,'deepseek');
  f.state.chat={id:'cached',workspace:f.state.workspace,provider:'deepseek'};
  value={binding:f.binding(),status:'unavailable',promptCache:{
    provider:'deepseek',turns:2,latest:{percent:35,cacheReadTokens:35,cacheWriteTokens:0,uncachedInputTokens:65},
    cumulative:{percent:63,turns:2,cacheReadTokens:126,cacheWriteTokens:0,totalInputTokens:200},
    dropNote:{code:'prefix-changed',prevPercent:91}
  }};
  f.state.context=value;f.context.StarportContext.render();await flush();
  const button=f.nodes['#context-indicator'];
  assert.match(button.title,/暂不支持 · 缓存命中：35%/);
  assert.equal(button['aria-label'],button.title);
  assert.deepEqual(button.children.map(node=>node.tag),['svg']);
  button.onclick();await flush();
  const find=()=>f.all(f.nodes['#context-dialog']);
  const text=()=>find().map(n=>n.text||'').join('\n');
  assert.match(text(),/模型窗口占用[\s\S]*提示词缓存[\s\S]*原工具自动压缩/);
  const grid=find().find(node=>node.class==='context-cache-grid');
  assert.equal(grid.children.length,2);
  assert.deepEqual(Array.from(grid.children,node=>Array.from(node.children,item=>item.text)),
    [['最近一轮命中率','35%'],['当前对话累计（2 轮）','63%']]);
  assert.match(text(),/最近一轮缓存读\n35 tokens[\s\S]*最近一轮未命中输入\n65 tokens/);
  assert.match(text(),/累计缓存读\n126 tokens[\s\S]*累计总输入\n200 tokens/);
  assert.match(text(),/输入前缀可能发生了变化/);
  assert.doesNotMatch(text(),/最近一轮缓存写|累计缓存写/);
  Object.assign(value.promptCache.latest,{hasCacheWrite:true,cacheWriteTokens:6});
  Object.assign(value.promptCache.cumulative,{hasCacheWrite:true,cacheWriteTokens:10});
  f.context.StarportContext.render();
  assert.match(text(),/最近一轮缓存写\n6 tokens[\s\S]*累计缓存写\n10 tokens/);
  value={binding:f.binding(),status:'unavailable'};
  f.state.context=value;f.context.StarportContext.render();
  assert.doesNotMatch(button.title,/缓存/);
  assert.doesNotMatch(text(),/提示词缓存|最近一轮命中率/);
  assert.ok(!find().some(node=>node.class==='context-cache-grid'));
});

test('cache values in the context indicator and both dialog columns preserve up to one decimal place',async()=>{
  const f=ui(async()=>f.state.context);
  f.state.chat={id:'cached',workspace:f.state.workspace};
  f.state.context={binding:f.binding(),status:'ready',usedTokens:203,windowTokens:1000};
  f.context.StarportContext.render();await flush();
  const button=f.nodes['#context-indicator'];
  button.onclick();await flush();
  for(const [percent,label] of [[94.9,'94.9%'],[35,'35%'],[0.01,'0.1%'],[99.99,'99.9%'],[0,'0%'],[100,'100%']]){
    f.state.context.promptCache={provider:'codex',latest:{percent},cumulative:{percent,turns:1}};
    f.context.StarportContext.render();
    assert.ok(button.title.endsWith('缓存命中：'+label),button.title);
    assert.equal(button['aria-label'],button.title);
    const grid=f.all(f.nodes['#context-dialog']).find(node=>node.class==='context-cache-grid');
    assert.deepEqual(Array.from(grid.children,node=>node.children[1].text),[label,label]);
  }
});
