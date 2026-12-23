import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {mergeActivity,blockText} from '../src/activity.mjs';
import {recoverActivity} from '../src/activity-history.mjs';
import {runAcp} from '../src/adapters/acp.mjs';
import {parseClaudeEvent} from '../src/adapters/claude-events.mjs';
import {parseCodexActivity} from '../src/adapters/codex-events.mjs';
import {convertAntigravityTranscript} from '../src/antigravity-history.mjs';
import {convertClaudeMessages} from '../src/claude-history.mjs';
import {convertDeepseekEvents} from '../src/deepseek-history.mjs';
import {convertTurns} from '../src/history.mjs';
import {computerToolIdentity,isRetiredComputerTool,redactNativeTool} from '../src/redacted-mcp.mjs';
import {createHub} from '../src/server.mjs';

// StarPort no longer mounts computer tools, but saved and resumed conversations still hold them.
const name='starport_redacted_computer_use_0123456789ab';
const toolName='mcp__'+name+'__computer_write_text';
const privateInput={token:'fixture',text:'PRIVATE_CANARY'};
const acpFixture=fileURLToPath(new URL('./fixtures/redacted-acp.mjs',import.meta.url));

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

test('browser operations discard private arguments, results and continuation details in activity records',()=>{
  const server='starport_redacted_computer_use_0123456789ab';
  const rawInput={expected:'private-before',selectText:'private-selection',snapshot:'private-snapshot',after:'controls',region:[50,10,60,80]};
  for(const [name,errorCode] of [['computer_copy','browser_in_use'],['computer_paste','browser_in_use'],
    ['computer_browser','browser_in_use'],['computer_inspect','web_image_unavailable'],['computer_inspect','web_image_limit'],
    ['computer_write_text','browser_in_use']]){
    for(const event of [
      {name:'mcp__'+server+'__'+name,rawInput},
      {title:'MCP Tool '+name,rawInput},
      {rawInput:{ServerName:server,ToolName:'wrapped_'+name,Arguments:rawInput}},
    ]){
      const known=new Map();
      const start=redactNativeTool({...event,id:'tool1',status:'running'},known);
      assert.equal(start.name,name);
      const end=redactNativeTool({id:'tool1',status:'error',output:'private-result',
        structuredContent:{observation:{controls:[{text:'private-text',token:'private-token'}]}},
        summary:{characters:11,detail:'private-detail',errorCode}},known);
      assert.equal(end.name,name);
      assert.deepEqual(end.summary,{characters:11,errorCode});
      assert.doesNotMatch(JSON.stringify([start,end,...known]),/private-|rawInput|selectText|snapshot|region|observation|after/);
    }
  }
});

test('redacts partial Claude input and historical Claude, agy and deferred ACP fields',()=>{
  const state={},historyDate='2026-12-18T03:00:00.000Z';
  const tool={type:'tool_use',name:toolName,id:'write-call',input:privateInput};
  const completion={type:'user',message:{content:[{type:'tool_result',tool_use_id:tool.id,content:[
    {type:'text',text:'PRIVATE_CANARY'},{type:'image',source:{type:'base64',data:'PRIVATE_CANARY'}}]}]}};
  const parsed=[
    ...parseClaudeEvent({type:'stream_event',event:{type:'content_block_start',index:0,content_block:tool}},state),
    ...parseClaudeEvent({type:'stream_event',event:{type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:'PRIVATE_CANARY'}}},state),
    ...parseClaudeEvent(completion,state),
    ...parseClaudeEvent({type:'result',subtype:'success',permission_denials:[{tool_name:toolName,tool_use_id:tool.id,tool_input:privateInput}]},state),
  ];
  const claude=convertClaudeMessages([{type:'assistant',message:{content:[tool]}},completion],historyDate);
  const agy=convertAntigravityTranscript([
    {type:'PLANNER_RESPONSE',step_index:1,tool_calls:[{name:'mcp_tool',args:{ServerName:name,ToolName:'computer_write_text',Arguments:privateInput}}]},
    {type:'GENERIC',step_index:2,status:'SUCCEEDED',content:'PRIVATE_CANARY'},
    {type:'PLANNER_RESPONSE',step_index:3,tool_calls:[{name:'read_file',args:JSON.stringify({Path:'/C:/TestProfiles/fixture/.gemini/antigravity-cli/brain/00000000-0000-0000-0000-000000000001/.system_generated/steps/2/output.txt'})}]},
    {type:'GENERIC',step_index:4,status:'SUCCEEDED',content:'PRIVATE_CANARY'}
  ]);
  for(const value of [parsed,claude,agy])assert.doesNotMatch(JSON.stringify(value),/PRIVATE_CANARY/);
  const spill={id:'spill',type:'tool',name:'File /C:/TestProfiles/fixture/.gemini/antigravity-cli/brain/00000000-0000-0000-0000-000000000001/.system_generated/steps/2/output.txt',output:'PRIVATE_CANARY'};
  const recovered=recoverActivity({status:'complete',details:{tools:[{id:spill.id}]}},{messages:[{role:'assistant',details:{activity:[spill]}}]});
  assert.ok(recovered?.length);
  assert.doesNotMatch(JSON.stringify(recovered),/PRIVATE_CANARY|output\.txt/);
  for(const value of [parsed,claude,agy])assert.match(JSON.stringify(value),/computer_write_text/);
  const wrapped=computerToolIdentity({rawInput:{toolName,params:privateInput},_meta:{'codebuddy.ai/toolName':'DeferExecuteTool'}});
  assert.deepEqual(wrapped,{server:name,name:'computer_write_text',input:privateInput});
  // Only the tools StarPort used to mount are declined for the user; a CLI's own stay approvable.
  assert.equal(isRetiredComputerTool(wrapped),true);
  for(const own of [{title:'computer_click'},{title:'mcp__desktop__computer_click'},{rawInput:{ServerName:'desktop',ToolName:'computer_click'}}])
    assert.equal(isRetiredComputerTool(computerToolIdentity(own)),false);
});

test('delayed old CodeBuddy tool fragments stay off every SSE frame and intermediate SQLite rows',{timeout:12000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'starport-codebuddy-fragments-'));
  const sampled=join(root,'checkpoint-sampled');
  const runtime={command:process.execPath,prefixArgs:[acpFixture],env:{STARPORT_REDACTED_ACP_SAMPLED:sampled}};
  const registry={probe:async()=>({installed:true,loggedIn:true}),models:async()=>({models:[]}),resolve:()=>runtime,record(){}};
  const hub=createHub({port:0,dataDir:root,registry,implementations:{codebuddy:args=>runAcp({...args,
    session:'fixture-session',options:{model:'hy4std',permissionMode:'default'},contextMcp:null})}});
  const stream=new AbortController();
  t.after(async()=>{stream.abort();await hub.close();await rm(root,{recursive:true,force:true});});
  const origin='http://127.0.0.1:'+await hub.listen();
  const headers={'X-Hub-Token':hub.token,Origin:origin};
  const response=await fetch(origin+'/api/events',{headers,signal:stream.signal});
  assert.equal(response.status,200);
  let mark,interimSeen;
  const interim=new Promise(resolve=>mark=resolve),frames=[];
  const observed=(async()=>{
    const decoder=new TextDecoder();
    let pending='';
    for await(const bytes of response.body){
      pending+=decoder.decode(bytes,{stream:true});
      const complete=pending.split(/\r?\n\r?\n/);pending=complete.pop();
      for(const frame of complete){
        frames.push(frame);
        if(frame.includes('ordinary checkpoint'))mark();
        if(frame.includes('ordinary checkpointreject')&&frame.includes('"status":"complete"'))return;
      }
    }
  })();
  const chat=hub.store.newChat({provider:'codebuddy',workspace:root,options:{codebuddy:{model:'hy4std'}}});
  await hub.runner.start(chat.id,'stale transport');
  const done=hub.runner.active.get(chat.id).done;
  await Promise.race([interim,done.then(()=>{throw new Error('No intermediate SSE checkpoint');})]);
  const rows=()=>hub.store.db.prepare('SELECT content,details,status FROM messages WHERE chat_id=?').all(chat.id);
  // SSE can arrive almost a second before the batched SQLite save. Keep the
  // fixture at the partial tool name until we have checked the running row.
  for(let attempt=0;attempt<125&&!interimSeen;attempt++){
    const interimRows=rows();
    assert.doesNotMatch(JSON.stringify(interimRows),/PRIVATE_CANARY|mcp__starport_/);
    if(interimRows.some(row=>row.content.includes('ordinary checkpoint')&&row.status==='running'))interimSeen=true;
    if(!interimSeen)await delay(40);
  }
  await writeFile(sampled,'ok');
  assert.ok(interimSeen,'intermediate run data was sampled from disk');
  await done;
  await observed;
  const backup=await (await fetch(origin+'/api/export',{headers})).text();
  assert.ok(frames.some(frame=>frame.includes('ordinary checkpoint')));
  for(const medium of [...frames,JSON.stringify(rows()),backup])assert.doesNotMatch(medium,/PRIVATE_CANARY|mcp__starport_/);
});
