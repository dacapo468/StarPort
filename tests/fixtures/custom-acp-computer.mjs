import assert from 'node:assert/strict';
import {appendFileSync} from 'node:fs';
import {createInterface} from 'node:readline';

const [scenario,log]=process.argv.slice(2);
if(process.argv.includes('--version')){console.log('unversioned development build');process.exit(0);}
const sessionId='private-fixture-session';
const send=packet=>console.log(JSON.stringify({jsonrpc:'2.0',...packet}));
const update=(sessionUpdate,item={},target=sessionId)=>send({method:'session/update',params:{sessionId:target,update:{sessionUpdate,...item}}});
const text=value=>update('agent_message_chunk',{content:{type:'text',text:value}});
const model=scenario==='unknown-model'?'':'demo-model';
const visual=['vision','no-image','point','wheel','drag'].includes(scenario);
// A local test double identifies each glyph in the PNG by pixel comparison.
// No access to the host's random answer, prompt text or desktop is required.
async function readDigits(data){
  const {default:sharp}=await import('sharp');
  const {acpDigitImage}=await import('../../src/adapters/custom-acp-computer.mjs');
  const cells=async buffer=>Promise.all(Array.from({length:6},(_,index)=>
    sharp(buffer).extract({left:index*100,top:0,width:100,height:160}).greyscale().raw().toBuffer()));
  const digits=[...await cells(await acpDigitImage('012345')),...await cells(await acpDigitImage('678901'))];
  return (await cells(Buffer.from(data,'base64'))).map(tile=>digits.findIndex(other=>tile.equals(other))).join('');
}
const options=(m=model,mode='build')=>[
  {id:'model',category:'model',currentValue:m,options:[model,'alternate'].map(value=>({value,
    _meta:visual?{inputModalities:['text','image']}:scenario==='text-only'?{inputModalities:['text']}:undefined}))},
  {id:'mode',category:'mode',currentValue:mode,options:['build','plan'].map(value=>({value}))},
];
let step=0,lastKey='',host=false;
for await(const line of createInterface({input:process.stdin})){
  const {id,method,params}=JSON.parse(line);
  if(!method)continue;
  const reply=result=>send({id,result});
  if(log)appendFileSync(log,method+'\n');
  if(method==='initialize'){
    host=!!params.clientCapabilities.subagents;
    reply({protocolVersion:scenario==='v2'?2:1,agentCapabilities:{
      promptCapabilities:{image:true},sessionCapabilities:{close:{},delete:{}}}});
  }else if(method==='session/new'){
    if(host)assert.deepEqual(params.mcpServers,[]);
    if(scenario==='login'){send({id,error:{code:-32000,message:'Authentication required'}});continue;}
    const configOptions=options(model,scenario==='plan'?'plan':'build');
    if(scenario==='readonly')configOptions.push({id:'sandbox',currentValue:'read-only'});
    if(scenario==='sandbox-on')configOptions.push({id:'sandbox',currentValue:true});
    if(scenario==='sandbox-off'||scenario==='sandbox-drift')configOptions.push({id:'sandbox',currentValue:'false'});
    if(scenario==='missing-mode')configOptions.pop();
    if(scenario==='no-write')configOptions.push({id:'can_write',currentValue:false});
    if(scenario==='edit-default')configOptions[1].currentValue='accept-edits';
    if(scenario==='child-on-open')update('tool_call',{toolCallId:'child'});
    if(scenario==='drift-on-open'&&!params.cwd.includes('starport-acp-selection-'))configOptions[0].currentValue='other';
    if(scenario==='legacy-switch')reply({sessionId,
      models:{currentModelId:'alternate',availableModels:[{modelId:model},{modelId:'alternate'}]},
      modes:{currentModeId:'plan',availableModes:[{id:'plan'},{id:'default'}]}});
    else if(scenario==='legacy')reply({sessionId,models:{currentModelId:model},modes:{currentModeId:'default'}});
    else reply({sessionId,configOptions});
  }else if(method==='session/set_model'&&scenario==='legacy-switch'){
    assert.equal(params.modelId,model);
    update('current_model_update',{currentModelId:model});
    reply({});
  }else if(method==='session/set_mode'&&scenario==='legacy-switch'){
    assert.equal(params.modeId,'default');
    reply({});
    setTimeout(()=>update('current_mode_update',{currentModeId:'default'}),30);
  }else if(method==='session/set_config_option'){
    assert.equal(params.configId,'model');
    reply({configOptions:options(scenario==='switch-failed'?model:params.value),
      ...scenario==='foreign-config'?{sessionId:'other'}:scenario==='readonly-config'?{readOnly:true}:{}});
  }else if(method==='session/prompt'){
    if(!host){
      text('normal reply');
      reply({stopReason:'end_turn'});
      continue;
    }
    assert.equal(params.sessionId,sessionId);
    if(params.prompt.at(-1).type==='image'){
      const image=params.prompt.at(-1);
      assert.equal(image.mimeType,'image/png');
      const digits=await readDigits(image.data);
      assert.match(digits,/^\d{6}$/);
      assert.ok(!params.prompt[0].text.includes(digits));
      if(scenario==='image-child')update('subagent_update',{sessionId:'child'});
      text(scenario==='wrong-image'?'000000':digits);
      if(scenario==='verbose-image')text('x'.repeat(160));
      reply({stopReason:'end_turn'});
      continue;
    }
    const instruction=params.prompt.at(-1).text;
    const key=instruction.match(/\["([a-f0-9]{20})","/)?.[1];
    assert.ok(key&&key!==lastKey);
    assert.doesNotMatch(JSON.stringify(params.prompt),/starport_redacted_|Bearer |"token"|\b[a-f0-9]{40}\b/);
    step++;
    if(scenario==='child')update('subagent_update',{sessionId:'child'});
    if(scenario==='nested-child')update('agent_message_chunk',{_meta:{vendor:{parentToolCallId:'private'}},content:{type:'text',text:' '}});
    if(scenario==='foreign-meta')update('agent_message_chunk',{_meta:{vendor:{requestingSessionId:'other'}},content:{type:'text',text:' '}});
    if(scenario==='readonly-meta')update('agent_message_chunk',{_meta:{canWrite:false},content:{type:'text',text:' '}});
    if(scenario==='mixed-mode')update('current_model_update',{currentModelId:model,currentModeId:'plan'});
    if(scenario==='mixed-model')update('current_mode_update',{currentModeId:'build',currentModelId:'wrong'});
    if(scenario==='sandbox-drift')update('config_option_update',{configOptions:[...options(),{id:'sandbox',currentValue:'true'}]});
    if(scenario==='foreign')update('agent_message_chunk',{content:{type:'text',text:'PRIVATE_CHILD'}},'foreign');
    if(scenario==='native')update('tool_call',{toolCallId:'PRIVATE_CALL',rawInput:{text:'PRIVATE_BODY'}});
    if(scenario==='model')update('current_model_update',{currentModelId:'wrong'});
    if(scenario==='mode')update('current_mode_update',{currentModeId:'plan'});
    if(scenario==='request')send({id:101,method:'session/request_permission',params:{sessionId,toolCall:{toolCallId:'PRIVATE_TOOL'}}});
    if(scenario==='cancel')update('agent_message_chunk',{content:{type:'text',text:'PRIVATE_PARTIAL'}});
    if(scenario==='drift-during-approval')setTimeout(()=>update('config_option_update',{configOptions:options('wrong')}),220);
    if(scenario==='late-child')setTimeout(()=>update('subagent_update',{sessionId:'child'}),220);
    if(scenario==='lost')setTimeout(()=>process.exit(2),220);
    let action=[key,'inspect'];
    if(step%2===0){
      const obs=JSON.parse(params.prompt[0].text.split('\n')[1]);
      assert.equal(!!params.prompt.find(item=>item.type==='image'),['vision','point','wheel','drag','calibrated'].includes(scenario));
      assert.equal(obs.controls.some(item=>item.label==='PRIVATE_BUTTON'),true);
      const edit=obs.controls.find(item=>item.editable),button=obs.controls.find(item=>item.label==='PRIVATE_BUTTON');
      action=scenario==='point'?[key,'point',30,45]:scenario==='write'?[key,'write',edit.id,'PRIVATE_WRITE']:
        scenario==='multi'&&step===2?[key,'click',button.id,'more']:[key,'click',button.id];
      if(scenario==='scroll')action=[key,'scroll',button.id,-3];
      if(scenario==='wheel')action=[key,'wheel',30,45,2];
      if(scenario==='drag')action=[key,'drag',30,45,30,120];
      if(scenario==='replay')action[0]=lastKey;
      if(scenario==='bad-id')action[2]=0;
      if(scenario==='bad-write')action=[key,'write',button.id,'PRIVATE_WRITE'];
      if(scenario==='bad-point')action=[key,'point',10,10];
      if(scenario==='bad-length')action=[key,'write',edit.id,'x'.repeat(1801)];
    }
    lastKey=key;
    update('agent_thought_chunk',{content:{type:'text',text:'PRIVATE_THOUGHT'}});
    const content=JSON.stringify(action);
    text(content.slice(0,6));
    text(content.slice(6)+(scenario==='double'?content:''));
    const changed={
      'reply-model':{modelId:'other'},'reply-mode':{currentModeId:'plan'},'reply-child':{_meta:{vendor:{agentId:'child'}}},
      'reply-policy':{readOnly:true},'reply-session':{sessionId:'other'},
    };
    reply({stopReason:scenario==='cancel'?'cancelled':'end_turn',usage:{bad:'PRIVATE_USAGE'},...step===2?changed[scenario]:{}});
  }else if(method==='session/close'||method==='session/delete')reply({});
  else if(method!=='session/cancel')throw Error('unexpected request');
}
