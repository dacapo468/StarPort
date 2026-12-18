import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ACP_PROVIDER_IDS } from '../src/provider-ids.mjs';
import { validateOptions } from '../src/providers.mjs';
import { loadModels } from '../src/models.mjs';
import { acpLaunchArgs, runAcp } from '../src/adapters/acp.mjs';
import { runZCode } from '../src/adapters/zcode.mjs';
import { computerCapability } from '../src/computer-use/capabilities.mjs';

const fixture=String.raw`
const {createInterface}=require('node:readline');
const {mkdirSync,appendFileSync}=require('node:fs');
const {join}=require('node:path');
const [protocol,scenario]=process.argv.slice(1); const acp=protocol==='acp';
const send=value=>console.log(JSON.stringify(acp?{jsonrpc:'2.0',...value}:value));
const first={providerId:'local',modelId:'alpha'},second={providerId:'local',modelId:'beta'};
let selected='alpha',level='low',mode='default',turn,load=false,approved;
let waitTurn=0;
const levels=()=>selected==='beta'?['off','max']:['low','high'];
const configOptions=()=>[
  {id:'model',category:'model',currentValue:selected,options:['alpha','beta'].map(value=>({value,name:value}))},
  {id:'reasoning_effort',category:'thought_level',currentValue:level,options:levels().map(value=>({value,name:value}))},
  {id:'mode',category:'mode',currentValue:mode,options:['default',scenario==='qoder-permission'?'acceptEdits':'plan'].map(value=>({value,name:value}))}
];
function event(type,payload) {send({method:'session/event',params:{sessionId:'s1',turnId:'t1',type,payload}});}
function verify(condition,message){if(!condition)throw new Error(message);}
const kimiWire=scenario?.startsWith('kimi-wire-');
const qoderModel=scenario?.startsWith('qoder-model:')?JSON.parse(scenario.slice(12)):null;
if(qoderModel)selected=qoderModel.current;
const kimiSession='session_11111111-2222-4333-8444-555555555555';
const kimiDirectory=kimiWire?join(process.env.KIMI_CODE_HOME,'sessions','wd_fixture',kimiSession):null;
const kimiWrite=entry=>appendFileSync(join(kimiDirectory,'agents','main','wire.jsonl'),JSON.stringify(entry)+'\n');
const kimiFailure=time=>({type:'turn.ended',reason:'failed',error:{message:'429 Quota exhausted <org-example>'},time});
createInterface({input:process.stdin}).on('line',line=>{
  const r=JSON.parse(line),p=r.params||{},reply=result=>send({id:r.id,result});
  try{
    verify(acp?r.jsonrpc==='2.0':!('jsonrpc' in r),'Wrong protocol envelope');
    if(r.id==='permission'){
      approved=acp?r.result.outcome.optionId==='once':r.result.decision==='allow';
      if(acp){send({method:'session/update',params:{sessionId:'s1',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:approved?'approved':'denied'}}}});send({id:turn.id,result:{stopReason:'end_turn'}});}
      else {event('part.delta',{delta:'answer',field:'text'});event('turn.completed',{response:approved?'answer approved':'answer stopped',resultType:'success'});}
      return;
    }
    if(r.method==='initialize')return reply({protocolVersion:1,agentCapabilities:{loadSession:true,promptCapabilities:{image:true}}});
    if(['session/new','session/load'].includes(r.method)){
      if(scenario==='qoder-login')return send({id:r.id,error:{code:-32000,message:'Authentication required: Authentication is required.'}});
      load=r.method==='session/load';
      if(qoderModel){
        verify(load===qoderModel.resume,'Wrong Qoder session mode');
        const model={id:'model',category:'model',currentValue:selected,
          options:[{group:'available',options:qoderModel.available.map(value=>({value,name:value}))}]};
        if(qoderModel.legacy)return reply({sessionId:'s1',models:{currentModelId:selected,
          availableModels:qoderModel.available.map(modelId=>({modelId,name:modelId}))}});
        return reply({sessionId:'s1',configOptions:[model]});
      }
      if(kimiWire){
        if(scenario!=='kimi-wire-missing-stop-event'){
          mkdirSync(join(kimiDirectory,'agents','main'),{recursive:true});
          mkdirSync(join(kimiDirectory,'logs'),{recursive:true});
        }
        if(scenario==='kimi-wire-previous-turn')kimiWrite(kimiFailure(Date.now()-60000));
        return reply({sessionId:kimiSession,configOptions:configOptions()});
      }
      return reply({sessionId:'s1',configOptions:configOptions()});
    }
    if(r.method==='session/set_config_option'){
      if(qoderModel){
        verify(p.configId==='model'&&p.value===qoderModel.selected,'Wrong Qoder model');
        selected=p.value;
        return reply({configOptions:[{id:'model',category:'model',currentValue:selected,options:qoderModel.available.map(value=>({value}))}]});
      }
      if(p.configId==='model'){selected=p.value;level=levels()[0];}
      if(p.configId==='reasoning_effort'){verify(levels().includes(p.value),'Unsupported effort');level=p.value;}
      if(p.configId==='mode')mode=p.value;
      return reply({configOptions:configOptions()});
    }
    if(r.method==='session/set_model'&&qoderModel){
      verify(p.modelId===qoderModel.selected,'Wrong Qoder legacy model');
      selected=p.modelId;
      return reply({});
    }
    if(r.method==='session/prompt'){
      if(scenario==='companion-wait'){
        const first=++waitTurn===1;
        verify(p.sessionId==='s1'&&p.prompt[0].text===(first?'Fixture':'Wait for call_test'),'Wrong ACP companion continuation');
        send({method:'session/update',params:{sessionId:'s1',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:first?'Waiting':'Final'}}}});
        return reply({stopReason:'end_turn'});
      }
      if(qoderModel){
        verify(selected===qoderModel.selected,'Qoder model not selected before prompting');
        send({method:'session/update',params:{sessionId:'s1',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'model reply'}}}});
        return reply({stopReason:'end_turn'});
      }
      if(scenario==='qoder-cancel'){
        send({method:'session/update',params:{sessionId:'s1',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'partial answer'}}}});
        return;
      }
      if(kimiWire){
        send({method:'session/update',params:{sessionId:kimiSession,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'partial reply'}}}});
        if(scenario==='kimi-wire-child-quota'){
          appendFileSync(join(kimiDirectory,'logs','kimi-code.log'),new Date().toISOString()+
            ' WARN llm request failed errorName=APIProviderQuotaExhaustedError errorMessage="429 5-hour usage limit" statusCode=429\n');
          setTimeout(()=>reply({stopReason:'end_turn'}),2400);
        }else if(scenario==='kimi-wire-end-turn'){
          reply({stopReason:'end_turn'});
          setTimeout(()=>kimiWrite(kimiFailure(Date.now())),20);
        }else if(scenario==='kimi-wire-missing-stop-event'){
          mkdirSync(join(kimiDirectory,'agents','main'),{recursive:true});
          kimiWrite(kimiFailure(Date.now()));
        }else reply({stopReason:'end_turn'});
        return;
      }
      if(scenario==='rpc-quota')return send({id:r.id,error:{code:-32603,message:'Internal error',data:{statusCode:429,details:'429 用量超限，将在 2099-01-01 12:00:00 UTC+8 重置。 Bearer fictional-token-value'}}});
      if(scenario==='quota'||scenario==='partial-quota'){
        if(scenario==='partial-quota')send({method:'session/update',params:{sessionId:'s1',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'partial answer'}}}});
        return reply({stopReason:'refusal',_meta:{'codebuddy.ai/errorMessage':JSON.stringify({code:-32603,message:'Internal error',data:{statusCode:429,details:'429 用量超限，将在 2099-01-01 12:00:00 UTC+8 重置。 Bearer fictional-token-value'}})}});
      }
      if(scenario==='qoder-refusal-details')return reply({stopReason:'refusal',errorMessage:'fixture detail'});
      if(scenario==='refusal')return reply({stopReason:'refusal'});
      verify(load&&selected==='beta'&&level==='max'&&mode===(scenario==='qoder-permission'?'acceptEdits':'plan'),'ACP settings missing');
      verify(p.prompt[1]?.type==='image','ACP image missing');
      turn=r;
      send({id:'permission',method:'session/request_permission',params:{toolCall:{toolCallId:'tool',title:'Read file',rawInput:{path:'sample.txt'}},options:[{kind:'allow_always',optionId:'permanent'},{kind:'allow_once',optionId:'once'},{kind:'reject_once',optionId:'reject'}]}});
      return;
    }
    if(scenario?.startsWith('zcode-computer')){
      const state={session:{sessionId:'s1'},settings:{mode:{current:'build'},model:{current:first,available:[{ref:first}]}},
        projection:{config:{planEnabled:scenario==='zcode-computer-plan'}}};
      if(['session/create','session/resume'].includes(r.method)){
        verify(r.method===(scenario==='zcode-computer-resume'?'session/resume':'session/create'),'Wrong session entry point');
        verify(p.mcpServers?.length===1&&p.mcpServers[0].type==='http'&&p.mcpServers[0].alwaysLoad&&p.mcpServers[0].isolation==='session','Missing protected MCP');
        if(scenario==='zcode-computer-refused')return send({id:r.id,error:{code:-32602,message:'mcpServers refused'}});
        return reply(state);
      }
      if(r.method==='session/setMode'||r.method==='session/setModel')return reply(state);
      if(r.method==='session/subscribe')return reply({});
      if(r.method==='session/close'){verify(p.sessionId==='s1','Close the scoped session');return reply({closed:true});}
      if(r.method==='session/send'){
        verify(['zcode-computer-new','zcode-computer-resume'].includes(scenario),'Protected turn was sent after setup failed');
        reply({accepted:true});event('turn.started',{inputId:p.inputId});
        event('part.delta',{field:'reasoning',delta:'PRIVATE_REASON'});
        event('tool.updated',{kind:'result',toolCallId:'test-tool',toolName:'mcp__starport_redacted_0123456789abcdef__computer_inspect',input:'PRIVATE_INPUT',result:'PRIVATE_RESULT'});
        event('turn.completed',{resultType:'success',response:'fixture completed'});
        return;
      }
    }
    if(['session/create','session/resume'].includes(r.method)){
      load=r.method==='session/resume';
      if(!load)verify(p.persistence==='deferred','Unexpected catalog persistence');
      return reply({session:{sessionId:'s1'},settings:{mode:{current:'build'},model:{current:first,available:[
        {ref:first,label:'Alpha',reasoning:{levels:[{value:'low',label:'Low'}]}},
        {ref:second,label:'Beta',reasoning:{levels:[{value:'max',label:'Max'}]}}
      ]}}});
    }
    if(r.method==='session/setModel'){selected=p.model.modelId;level=p.model.options?.reasoningLevel;verify(p.persistAsWorkspaceLastUsed===false,'Global model overwrite');return reply({});}
    if(r.method==='session/setMode'){mode=p.mode;return reply({});}
    if(r.method==='session/subscribe')return reply({});
    if(r.method==='session/send'){
      if(scenario==='companion-wait'){
        const first=++waitTurn===1;
        verify(p.sessionId==='s1'&&p.content===(first?'Fixture':'Wait for call_test'),'Wrong ZCode companion continuation');
        reply({accepted:true});event('turn.started',{inputId:p.inputId});
        event('part.delta',{delta:first?'Waiting':'Final',field:'text'});
        event('turn.completed',{resultType:'success'});
        return;
      }
      verify(load&&selected==='beta'&&level==='max'&&mode==='plan','ZCode settings missing');
      verify(p.attachments[0]?.dataBase64==='YQ==','ZCode image missing');
      reply({accepted:true});event('turn.started',{inputId:p.inputId});
      send({id:'permission',method:'interaction/requestPermission',params:{sessionId:'s1',toolCallId:'tool',toolName:'Read',input:{path:'sample.txt'},options:[{response:{decision:'allow'}}]}});
      return;
    }
    throw new Error('Unexpected method: '+r.method);
  }catch(error){send({id:r.id,error:{code:-32603,message:error.message}});}
});`;

const runtime=(wire,scenario)=>({command:process.execPath,prefixArgs:['-e',fixture,'--',wire,...scenario?[scenario]:[]]});
const cwd=process.cwd();
const image={mime:'image/png',data:'YQ=='};

for(const name of ['new','resume','refused','missing-list','plan'])test(`ZCode protected session ${name}`,async()=>{
  const events=[],closed=[];
  const endpoint={computer:true,name:'starport_redacted_0123456789abcdef',
    http:{name:'starport_redacted_0123456789abcdef',type:'http',url:'http://127.0.0.1:1/mcp',headers:[]},
    requestTimeoutMs:35000,confirmIdentity(){},suspendIdentity(){},confirmAcpMount:async()=>name!=='missing-list',
    close:reason=>closed.push(reason)};
  const promise=runZCode({runtime:runtime('zcode','zcode-computer-'+name),runtimeVersion:'0.18.0',
    capability:{...computerCapability('zcode'),verifiedVersions:['0.18.0']},options:{model:'local/alpha',permissionMode:'build'},
    session:name==='resume'?'s1':undefined,prompt:'Fixture',cwd,turnMcp:endpoint,authorizedModel:'local/alpha',emit:e=>events.push(e),setControl(){}});
  if(['new','resume'].includes(name)){
    await promise;
    assert.equal(events.find(event=>event.type==='final-answer')?.text,'fixture completed');
    assert.equal(events.find(event=>event.type==='tool')?.name,'computer_inspect');
    assert.doesNotMatch(JSON.stringify(events),/PRIVATE_/);
  }else{
    await assert.rejects(promise,{code:'computer_authorization_changed',beforeLaunch:true});
    assert.deepEqual(closed,['revoke']);
    assert.equal(events.length,0);
  }
});

for(const [provider,wire,run] of [['qoder','acp',runAcp],['zcode','zcode',runZCode]]){
  test(`${provider} sends a companion reminder in the same session`,{timeout:10000},async()=>{
    const events=[];
    let checks=0;
    await run({provider,runtime:runtime(wire,'companion-wait'),options:provider==='qoder'?{model:'alpha'}:{},cwd,prompt:'Fixture',
      contextTools:{pendingCallFollowUp:()=>++checks===1?{attempt:1,maxAttempts:2,callIds:['call_test'],note:'Reminder',prompt:'Wait for call_test'}:null},
      emit:event=>events.push(event),setControl(){}});
    assert.equal(checks,2);
    assert.equal(events.filter(e=>e.type==='session').length,1);
    assert.equal(events.filter(e=>e.type==='replace').at(-1).text,'Final');
    assert.equal(events.filter(e=>e.type==='final-answer').at(-1).text,'Final');
    assert.equal(events.filter(e=>e.kind==='companion-wait-nudged').length,1);
  });
}

for (const scenario of ['end-turn', 'missing-stop-event', 'child-quota', 'previous-turn']) {
  test('Kimi syncs native logs with ACP (' + scenario + ')', async t => {
    const home = await mkdtemp(join(tmpdir(), 'starport-kimi-log-'));
    t.after(() => rm(home, { recursive: true, force: true }));
    const events = [];
    const promise = runAcp({ provider: 'kimi', runtime: { ...runtime('acp', 'kimi-wire-' + scenario),
      env: { KIMI_CODE_HOME: home } }, options: {}, cwd, signal: t.signal, prompt: 'Offline fixture.',
      emit: event => events.push(event), setControl() {} });
    if (['end-turn', 'missing-stop-event'].includes(scenario)) {
      await assert.rejects(promise, { message: 'Kimi Code 请求失败：429 Quota exhausted [已隐藏账户标识]' });
      assert.ok(!events.some(event => event.type === 'final-answer'));
    } else {
      await promise;
      const notice = events.findIndex(event => event.type === 'notice');
      const answer = events.findIndex(event => event.type === 'final-answer');
      assert.ok(answer >= 0);
      if (scenario === 'child-quota') {
        assert.ok(notice >= 0 && notice < answer);
        assert.match(events[notice].text, /5-hour usage limit/);
      } else assert.equal(notice, -1);
    }
    assert.equal(events.find(event => event.type === 'delta').text, 'partial reply');
  });
}

test('CodeBuddy starts with the permission selected in its companion settings',()=>{
  assert.deepEqual(acpLaunchArgs('codebuddy',{model:'kimi-k3.1-pro',effort:'max',permissionMode:'bypassPermissions'}),
    ['--acp','--model','kimi-k3.1-pro','--effort','max','--permission-mode','bypassPermissions']);
  assert.ok(!acpLaunchArgs('kimi',{permissionMode:'plan'}).includes('--permission-mode'));
});

test('Qoder explains how to sign in when the CLI rejects opening a session',async()=>{
  await assert.rejects(runAcp({provider:'qoder',runtime:runtime('acp','qoder-login'),options:{model:'alpha'},cwd,
    prompt:'Test login.',emit(){},setControl(){}}),/qoder login/);
});

test('Qoder CLI CN launches ACP and reports native session errors',async()=>{
  assert.deepEqual(acpLaunchArgs('qodercn',{}),['--acp']);
  for(const [scenario,message] of [
    ['qoder-login','Qoder CLI CN 尚未登录，请在终端运行 qodercn login 后重试。'],
    ['refusal','Qoder CN 拒绝了本次请求，未提供具体原因。'],
    ['qoder-refusal-details','Qoder CN 请求失败：fixture detail']
  ])await assert.rejects(runAcp({provider:'qodercn',runtime:runtime('acp',scenario),options:{model:'alpha'},cwd,
    prompt:'Offline fixture.',emit(){},setControl(){}}),{message});
});

for(const [description,scenario,model] of [
  ['explicit legacy choice on a fresh session',{current:'auto',available:['entry'],selected:'entry',legacy:true},'entry'],
  ['no implicit first model on resume',{resume:true,current:'expired',available:['entry','pro'],selected:'entry'}],
  ['valid model on resume',{resume:true,current:'pro',available:['entry','pro'],selected:'pro'},'pro'],
  ['explicit model over the first model',{current:'auto',available:['entry','pro'],selected:'pro'},'pro'],
  ['explicit unavailable model',{current:'auto',available:['entry','pro'],selected:'entry'},'auto'],
  ['no implicit native default without a catalog',{current:'auto',available:[],selected:'auto'}]
]){
  for(const provider of ['qoder','qodercn'])test(provider+' uses '+description,async()=>{
    const events=[];
    const turn=runAcp({provider,runtime:runtime('acp','qoder-model:'+JSON.stringify({resume:false,...scenario})),
      options:{model},session:scenario.resume?'s1':undefined,cwd,prompt:'Check model.',
      emit:event=>events.push(event),setControl(){}});
    if(!model){
      await assert.rejects(turn,/请选择模型/);
      assert.equal(events.length,0);
    }else if(!scenario.available.includes(model)){
      await assert.rejects(turn,/不支持 auto/);
      assert.equal(events.length,0);
    }else{
      await turn;
      assert.equal(events.find(event=>event.type==='session').model,scenario.selected);
      assert.equal(events.find(event=>event.type==='final-answer').text,'model reply');
    }
  });
}

test('Stopping a Qoder reply retains streamed text and interrupts the turn',async()=>{
  const events=[];
  let stop, stopping;
  const turn=runAcp({provider:'qoder',runtime:runtime('acp','qoder-cancel'),options:{model:'alpha'},cwd,prompt:'Test interruption.',
    setControl(control){stop=control.stop;},
    emit(event){events.push(event);if(event.type==='delta')stopping=stop();}});
  await assert.rejects(turn,{canceled:true});
  await stopping;
  assert.deepEqual(events.filter(event=>event.type==='delta').map(event=>event.text),['partial answer']);
  assert.ok(!events.some(event=>event.type==='final-answer'));
});

for(const provider of [...ACP_PROVIDER_IDS.filter(id=>id!=='mcode'),'zcode']){
  test(`${provider} reads models, restores sessions and routes one-time requests`,async()=>{
    const zcode=provider==='zcode',cli=runtime(zcode?'zcode':'acp',['qoder','qodercn'].includes(provider)?'qoder-permission':undefined);
    const model=zcode?'local/beta':'beta';
    const result=await loadModels(provider,cli,cwd,cwd);
    assert.deepEqual(result.models.find(row=>row.id===model).effort.choices.at(-1).value,'max');
    const options=validateOptions(provider,{model,effort:'max',permissionMode:['qoder','qodercn'].includes(provider)?'acceptEdits':'plan'});
    for(const unattended of [false,true]){
      const events=[];let control;
      await (zcode?runZCode:runAcp)({provider,runtime:cli,options,session:'s1',cwd,prompt:'Read sample.txt',images:[image],unattended,
        setControl:value=>{control=value;},emit:event=>{
          events.push(event);
          if(event.type==='approval')control.answer(event.request.id,{decision:'accept'});
        }});
      assert.equal(events.find(event=>event.type==='session').id,'s1');
      assert.equal(events.some(event=>event.type==='approval'),!unattended);
      assert.equal(events.find(event=>event.type==='final-answer').text,zcode?(unattended?'answer stopped':'answer approved'):(unattended?'denied':'approved'));
    }
  });
}

for(const scenario of ['quota','partial-quota','refusal']){
  test(`CodeBuddy reports ${scenario} as a failed turn`,async()=>{
    const events=[];
    const message=scenario==='refusal'?'CodeBuddy 拒绝了本次请求，未提供具体原因。':
      'CodeBuddy 请求失败：429 用量超限，将在 2099-01-01 12:00:00 UTC+8 重置。 [已隐藏凭据]';
    await assert.rejects(runAcp({provider:'codebuddy',runtime:runtime('acp',scenario),options:{},cwd,
      prompt:'Reply with an example.',emit:event=>events.push(event),setControl:()=>{}}),{message});
    assert.deepEqual(events.filter(event=>event.type==='delta').map(event=>event.text),scenario==='partial-quota'?['partial answer']:[]);
    assert.ok(!events.some(event=>event.type==='final-answer'));
  });
}

test('ACP reports redacted JSON-RPC error details instead of Internal error',async()=>{
  const events=[];
  await assert.rejects(runAcp({provider:'kimi',runtime:runtime('acp','rpc-quota'),options:{},cwd,
    prompt:'Reply with an example.',emit:event=>events.push(event),setControl:()=>{}}),
  {message:'CLI 请求失败：429 用量超限，将在 2099-01-01 12:00:00 UTC+8 重置。 [已隐藏凭据]'});
  assert.ok(!events.some(event=>event.type==='final-answer'));
});
