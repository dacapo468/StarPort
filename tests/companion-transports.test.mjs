import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../src/storage.mjs';
import {Runner} from '../src/runner.mjs';
import {Workflows} from '../src/workflows.mjs';
import {ACP_PROVIDER_IDS} from '../src/provider-ids.mjs';
import {contextCommandBridge,usesContextBridge} from '../src/context-tools.mjs';
import {runAcp} from '../src/adapters/acp.mjs';
import {runZCode} from '../src/adapters/zcode.mjs';
import {exec} from '../src/process.mjs';

const toolNames=['starport_companion_call','starport_companion_wait'];
const definitions=toolNames.map(name=>({name,description:name,inputSchema:{type:'object',properties:{}}}));
const agentCode=String.raw`
import assert from 'node:assert/strict';
import {createInterface} from 'node:readline';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const [provider]=process.argv.slice(1);
const acp=provider!=='zcode';
const send=body=>console.log(JSON.stringify(acp?{jsonrpc:'2.0',...body}:body));
let server;
async function askCompanion(){
  const configIndex=process.argv.indexOf('--mcp-config');
  if(provider==='codebuddy'){
    const configs=JSON.parse(process.argv[configIndex+1]).mcpServers;
    const [name,config]=Object.entries(configs)[0];
    const allowed=process.argv[process.argv.indexOf('--allowedTools')+1].split(',');
    assert.deepEqual(allowed.filter(tool=>tool.includes('__starport_companion_')), ['starport_companion_call','starport_companion_wait'].map(tool=>'mcp__'+name+'__'+tool));
    assert.deepEqual(Object.keys(config.env),['STARPORT_CONTEXT_URL','STARPORT_CONTEXT_TOKEN']);
    server={...config,env:Object.entries(config.env).map(([name,value])=>{
      assert.equal(value,String.fromCharCode(36)+'{'+name+'}');
      return {name,value:process.env[name]};
    })};
  }
  assert.ok(server,'Host supplied no MCP server');
  const client=new Client({name:'fixture',version:'1'},{capabilities:{}});
  const transport=server.type==='http'
    ? new StreamableHTTPClientTransport(new URL(server.url),{requestInit:{headers:Object.fromEntries(server.headers.map(({name,value})=>[name,value]))}})
    : new StdioClientTransport({command:server.command,args:server.args,
        env:{...process.env,...Object.fromEntries((server.env||[]).map(({name,value})=>[name,value]))}});
  try{
    await client.connect(transport);
    assert.deepEqual((await client.listTools()).tools.map(tool=>tool.name).filter(name=>name.startsWith('starport_companion_')),['starport_companion_call','starport_companion_wait']);
    const result=await client.callTool({name:'starport_companion_call',arguments:{companion:'levi',gear:'field',task:'test payload'}});
    const job=JSON.parse(result.content[0].text);
    const waiting=await client.callTool({name:'starport_companion_wait',arguments:{callId:job.callId}});
    const blocked=await client.callTool({name:'not_a_starport_tool',arguments:{}});
    assert.equal(blocked.isError,true);
    return JSON.parse(waiting.content[0].text).output;
  }finally{await client.close();}
}

for await(const line of createInterface({input:process.stdin})){
  const {id,method,params={}}=JSON.parse(line),reply=result=>send({id,result});
  try{
    if(method==='initialize'){
      reply({protocolVersion:1,agentCapabilities:{loadSession:true,...['kimi','mcode'].includes(provider)?{mcpCapabilities:{http:true}}:{}}});
    }else if(['session/new','session/load','session/create','session/resume'].includes(method)){
      [server]=params.mcpServers||[];
      if(!acp)assert.equal(server.isolation,'session');
      reply(acp?{sessionId:'fixture',models:{currentModelId:'fixture',availableModels:[{modelId:'fixture',name:'Fixture'}]},
        ...provider==='mcode'?{modes:{currentModeId:'default',availableModes:[{id:'default'}]},configOptions:[{id:'permissionMode',currentValue:'default',options:[{value:'default'}]}]}:{}}:{session:{sessionId:'fixture'}});
    }else if(method==='session/subscribe'){
      reply({});
    }else if(method==='session/prompt'){
      const text=await askCompanion();
      send({method:'session/update',params:{sessionId:'fixture',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}});
      reply({stopReason:'end_turn'});
    }else if(method==='session/send'){
      const response=await askCompanion();
      reply({accepted:true});
      const event=(type,payload)=>send({method:'session/event',params:{sessionId:'fixture',turnId:'turn',type,payload}});
      event('turn.started',{inputId:params.inputId});
      event('turn.completed',{resultType:'success',response});
    }
  }catch(error){send({id,error:{code:-32603,message:error.stack}});}
}
`;

function fixture(){
  const calls=[];
  const host={definitions,async call(name,args){
    if(!toolNames.includes(name))throw Error('Out of scope');
    calls.push([name,args]);
    return name===toolNames[0]?{callId:'test-call'}:{status:'done',output:'Levi delivered'};
  }};
  return {host,calls};
}

for(const provider of [...ACP_PROVIDER_IDS,'zcode']){
  test(provider+' provisions fresh and resumed sessions with working scoped MCP tools',async t=>{
    const {host,calls}=fixture();
    const endpoints=[];
    for(const session of [undefined,'fixture']){
      const bridge=await contextCommandBridge(host,{mcp:true});
      endpoints.push(bridge.env.STARPORT_CONTEXT_URL);
      const events=[];
      try{
        await (provider==='zcode'?runZCode:runAcp)({provider,options:provider==='zcode'?{}:{model:'fixture'},session,
          runtime:{command:process.execPath,prefixArgs:['--input-type=module','-e',agentCode,'--',provider]},
          cwd:process.cwd(),prompt:'Delegate this test',contextEnv:bridge.env,contextMcp:bridge.mcp,
          unattended:true,emit:event=>events.push(event),setControl(){}});
        assert.equal(events.find(event=>event.type==='final-answer').text,'Levi delivered');
      }finally{await bridge.close();}
    }
    assert.notEqual(endpoints[0],endpoints[1]);
    const expected=[['starport_companion_call',{companion:'levi',gear:'field',task:'test payload'}],['starport_companion_wait',{callId:'test-call'}]];
    assert.deepEqual(calls,[...expected,...expected]);
  });
}

test('command-bridge clients use the shipped helper and the current turn credential',async t=>{
  const {host,calls}=fixture();
  for(const provider of ['antigravity','deepseek'])assert.ok(usesContextBridge(provider));
  const bridge=await contextCommandBridge(host);
  try{
    const helper=new URL('../scripts/context-tool.mjs',import.meta.url);
    const {stdout}=await exec(process.execPath,[fileURLToPath(helper),
      'starport_companion_call','--companion','levi','--task','command fixture'],{env:{...process.env,...bridge.env}});
    assert.equal(JSON.parse(stdout).callId,'test-call');
    const res=await fetch(bridge.env.STARPORT_CONTEXT_URL,{method:'POST',body:JSON.stringify({list:true})});
    assert.equal(res.status,403);
  }finally{await bridge.close();}
  assert.equal(calls.length,1);
});

for(const provider of ['codebuddy','qoder','qodercn','mcode'])test(provider+' delegates through the actual room runner and receives the Codex worker result',async t=>{
  const workspace=mkdtempSync(join(tmpdir(),'starport-'+provider+'-tools-'));
  const source=agentCode.replace(/from '(@modelcontextprotocol[^']+)'/g,(_,name)=>'from '+JSON.stringify(import.meta.resolve(name)));
  const registry={resolve:id=>({command:process.execPath,prefixArgs:id===provider
    ?['--input-type=module','-e',source,'--',provider]:[]}),probe:async()=>({installed:true,loggedIn:true}),record(){}};
  const store=new Store(':memory:'),runner=new Runner(store,registry,()=>{},{
    codex:async({prompt,emit})=>{
      assert.match(prompt,/test payload/);
      emit({type:'replace',text:'Levi delivered'});
      emit({type:'final-answer',text:'Levi delivered'});
    }
  });
  const workflows=new Workflows({store,runner,registry,dataDir:workspace});
  t.after(async()=>{await workflows.close();await runner.close();store.close();rmSync(workspace,{recursive:true,force:true});});
  const room=store.group(provider+' hooks'),chat=store.newChat({group_id:room.id,provider,workspace,
    options:{[provider]:{model:'fixture'}}});
  workflows.createCompanion({name:'levi',provider:'codex',gearVersion:2,gears:[{id:'field',name:'实测',provider:'codex',model:'fixture'}]},{id:'levi'});
  workflows.addMember(room.id,'levi');
  const run=await runner.start(chat.id,'Delegate work to Levi');
  await run.done;
  const answer=store.messageById(chat.id,run.assistant.id);
  assert.equal(answer.status,'complete',answer.details?.error);
  assert.equal(answer.content,'Levi delivered');
  const call=store.messages(chat.id).find(message=>message.details?.workflowRun?.kind==='call').details.workflowRun;
  assert.equal(call.status,'done');
  assert.equal(call.steps[0].companionId,'levi');
  assert.equal(call.steps[0].gearName,'实测');
});
