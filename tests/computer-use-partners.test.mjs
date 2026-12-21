import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {runClaude} from '../src/adapters/claude.mjs';
import {runAcp} from '../src/adapters/acp.mjs';
import {createHub} from '../src/server.mjs';
import {Runner} from '../src/runner.mjs';
import {parseClaudeEvent} from '../src/adapters/claude-events.mjs';
import {convertClaudeMessages} from '../src/claude-history.mjs';
import {convertAntigravityTranscript} from '../src/antigravity-history.mjs';
import {recoverActivity} from '../src/activity-history.mjs';
import {COMPUTER_READ_ONLY_UNSUPPORTED,computerApproval,computerCapability,computerSupport,computerVersionStatus} from '../src/computer-use/capabilities.mjs';
import {isAuthorizedComputerTool,computerToolIdentity,exactComputerToolIdentity} from '../src/redacted-mcp.mjs';
import {openTurnMcp} from '../src/turn-mcp.mjs';

const name='starport_redacted_computer_use_0123456789ab';
const toolName='mcp__'+name+'__computer_write_text';
const privateInput={token:'fixture',text:'PRIVATE_CANARY'};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const acpFixture=fileURLToPath(new URL('./fixtures/computer-use-acp.mjs',import.meta.url));
const claudeModel='claude-opus-5-5';
const claudeProbeResult=uuid=>({type:'result',subtype:'success',user_message_uuid:uuid,num_turns:0,
  usage:{input_tokens:0,output_tokens:0,cache_read_input_tokens:0,cache_creation_input_tokens:0}});

test('descriptors select verified releases, ACP path, partner and effective permission mode',()=>{
  for(const provider of ['kimi','qoder','qodercn','deepseek','custom-acp-agent'])assert.equal(computerSupport({provider}).supported,false);
  assert.equal(computerSupport({provider:'codex',options:{permissionMode:'full-access'}}).supported,true);
  assert.equal(computerSupport({provider:'claude',version:'2.1.337 (Claude Code)',options:{permissionMode:'acceptEdits'}}).supported,true);
  assert.equal(computerSupport({provider:'claude',version:'2.1.337',options:{permissionMode:'auto'}}).supported,true);
  assert.equal(computerSupport({provider:'claude',version:'2.1.337',options:{permissionMode:'bypassPermissions'}}).supported,true);
  assert.equal(computerSupport({provider:'claude',version:'2.1.337',options:{permissionMode:'dontAsk'}}).supported,false);
  assert.equal(computerSupport({provider:'claude',version:'2.1.338'}).compatibility,'pending');
  assert.match(computerSupport({provider:'claude',version:'3.0.0'}).reason,/更新适配器/);
  assert.equal(computerSupport({provider:'antigravity',version:'1.6.0',nativeAcp:false}).supported,false);
  assert.equal(computerSupport({provider:'antigravity',version:'1.6.0',nativeAcp:true,options:{permissionMode:'allow-all'}}).supported,true);
  assert.equal(computerSupport({provider:'antigravity',version:'1.6.0',nativeAcp:true,options:{permissionMode:'allow-all',mode:'plan'}}).supported,false);
  assert.equal(computerSupport({provider:'antigravity',version:'1.6.0',nativeAcp:true,options:{permissionMode:'configured',mode:'auto'}}).supported,true);
  assert.equal(computerSupport({provider:'codebuddy',version:'2.191.2',options:{permissionMode:'acceptEdits',model:'hy4std'}}).supported,true);
  assert.equal(computerSupport({provider:'codebuddy',version:'2.191.3',options:{permissionMode:'acceptEdits',model:'hy4std'}}).probeRequired,true);
  // One rule: a mode that can write files may use the computer; a mode that cannot, may not.
  for(const [provider,options,version,nativeAcp] of [['codebuddy',{permissionMode:'plan',model:'hy4std'},'2.191.2'],
    ['claude',{permissionMode:'plan'},'2.1.337'],['antigravity',{permissionMode:'allow-all',mode:'plan'},'1.6.0',true],
    ['codex',{permissionMode:'ask',sandbox:'read-only'}],['codex',{}],['codex',{sandbox:'read-only'}]])
    assert.equal(computerSupport({provider,version,nativeAcp,options}).reason,COMPUTER_READ_ONLY_UNSUPPORTED,provider+' '+JSON.stringify(options));
  // Codex plan mode plans first and then works, so it keeps computer use.
  assert.equal(computerSupport({provider:'codex',options:{permissionMode:'ask',sandbox:'workspace-write',mode:'plan'}}).supported,true);
  assert.equal(computerSupport({provider:'codex',options:{permissionMode:'auto-review',mode:'plan'}}).supported,true);
  assert.equal(computerSupport({provider:'codex',options:{permissionMode:'full-access',mode:'goal'}}).supported,false);
  // Ollama has no file or shell tools in StarPort.
  assert.match(computerSupport({provider:'ollama',version:'0.40.24',options:{}}).reason,/不能修改文件/);
  for(const provider of ['qoder','qwen','copilot','zcode','mcode','opencode'])
    assert.match(computerSupport({provider,version:computerCapability(provider).pendingVersions[0],options:{}}).reason,/未经实测/,provider);
  assert.equal(computerSupport({provider:'qodercn',version:'1.1.107',options:{permissionMode:'default',model:'qmodel_latest'}}).supported,true);
  assert.equal(computerSupport({provider:'claude',version:'2.1.337-canary'}).supported,false);
  assert.equal(computerSupport({provider:'claude',version:'2.1.338'}).supported,false);
  assert.equal(computerSupport({provider:'antigravity',version:'1.6.1',nativeAcp:true}).compatibility,'pending');
  assert.equal(computerSupport({provider:'codex',options:{permissionMode:'ask',sandbox:'workspace-write'}}).compatibility,'native');
  assert.equal(computerSupport({provider:'codebuddy',version:'2.191.2',options:{permissionMode:'bypassPermissions'}}).supported,true);
  assert.equal(computerSupport({provider:'codebuddy',version:'2.191.2',options:{permissionMode:'dontAsk'}}).supported,false);
  // Approval follows the user's mode: the ask family keeps cards, auto-approving modes skip them.
  for(const [provider,options,approval] of [['codex',{permissionMode:'ask'},'ask'],['codex',{permissionMode:'full-access'},'auto'],
    ['codex',{permissionMode:'auto-review'},'auto'],['claude',{permissionMode:'default'},'ask'],['claude',{permissionMode:'acceptEdits'},'ask'],
    ['claude',{permissionMode:'auto'},'auto'],['claude',{permissionMode:'bypassPermissions'},'auto'],
    ['antigravity',{permissionMode:'configured',mode:'auto'},'ask'],['antigravity',{permissionMode:'allow-all',mode:'auto'},'auto'],
    ['codebuddy',{permissionMode:'acceptEdits'},'ask'],['codebuddy',{permissionMode:'bypassPermissions'},'auto']])
    assert.equal(computerApproval(provider,options),approval,provider+' '+JSON.stringify(options));
  assert.equal(computerSupport({provider:'codebuddy',version:'2.191.2',companionId:'default_deepseek',options:{model:'deepseek-v4.1-flash'}}).supported,false);
});

test('new ACP profiles require behavior evidence and map permissions explicitly',()=>{
  assert.equal(computerVersionStatus({path:'acp'},'0.29.1'),'unavailable');
  assert.equal(computerVersionStatus({path:'acp',verifiedVersions:['0.29.1']},'0.29.2'),'candidate');
  assert.equal(computerVersionStatus({path:'acp',verifiedVersions:['0.29.1']},'0.30.0'),'unavailable');
  assert.equal(computerVersionStatus({path:'acp',verifiedVersions:['0.29.1']},'0.29.2-rc.1'),'unavailable');
  assert.equal(computerVersionStatus({path:'acp',verifiedVersions:['0.29.2-rc.1']},'0.29.2-rc.1'),'verified');
  assert.equal(computerVersionStatus({path:'acp',verifiedVersions:['0.29.2-rc.1']},'0.29.2'),'unavailable');
  for(const [provider,version,ask,auto,denied] of [
    ['qwen','0.29.1',['default','auto-edit'],['auto','yolo'],['plan']],
    ['qodercn','1.1.107',['default','acceptEdits'],['auto','bypassPermissions'],['dontAsk','plan']],
    ['grok','grok 1.0.92 (b06756fd6256)',['default','acceptEdits'],[],['auto','bypassPermissions','plan']],
    ['opencode','opencode v2.4.5',['default','build'],[],['auto','plan']],
  ]){
    const descriptor=computerCapability(provider);
    assert.ok(Array.isArray(descriptor.verifiedVersions));
    const capability={...descriptor,verifiedVersions:[version.replace(/^(?:grok |opencode v)/,'').split(' ')[0]]};
    for(const permissionMode of [...ask,...auto]){
      const options={permissionMode};
      assert.equal(computerSupport({provider,capability,version,options}).supported,true);
      assert.equal(computerApproval(provider,options,capability),auto.includes(permissionMode)?'auto':'ask');
    }
    for(const permissionMode of denied)
      assert.equal(computerSupport({provider,capability,version,options:{permissionMode}}).supported,false);
  }
  assert.match(computerSupport({provider:'qoder',version:'1.1.107',loggedIn:false}).reason,/qoder login/);
  assert.equal(computerSupport({provider:'qoder',version:'1.1.107'}).compatibility,'pending');
  assert.equal(computerSupport({provider:'qodercn',version:'1.1.107'}).compatibility,'verified');
  assert.equal(computerSupport({provider:'qodercn',version:'1.1.108'}).compatibility,'pending');
});

test('batch two descriptors keep work modes, approval policy and login status separate',()=>{
  const uri='https://agentclientprotocol.com/protocol/session-modes#';
  const copilot={...computerCapability('copilot'),verifiedVersions:['1.0.121']};
  for(const mode of [uri+'agent',uri+'autopilot'])for(const computerToolPolicy of ['off','on','auto']){
    const options={permissionMode:mode,computerToolPolicy};
    assert.equal(computerSupport({provider:'copilot',capability:copilot,version:'GitHub Copilot CLI 1.0.121.',options}).supported,true);
    assert.equal(computerApproval('copilot',options,copilot),computerToolPolicy==='off'?'ask':'auto');
  }
  assert.match(computerSupport({provider:'copilot',capability:copilot,version:'1.0.121',options:{permissionMode:uri+'plan'}}).reason,/权限模式/);
  assert.deepEqual(copilot.acp.serverToolArgs('fixture'),['--available-tools','fixture-computer_inspect','fixture-computer_click','fixture-computer_write_text','fixture-computer_scroll','fixture-computer_drag','fixture-computer_press_key']);
  assert.match(computerSupport({provider:'kimi',version:'0.34.0'}).reason,/子代理能调用电脑工具/);
  assert.match(computerSupport({provider:'kimi',version:'0.34.0',options:{permissionMode:'default'}}).reason,/子代理能调用电脑工具/);
  assert.match(computerCapability('kimi').acp.toolAddress('fixture'),/select_tools.*fixture/);
  assert.match(computerSupport({provider:'mcode',version:'0.8.4',loggedIn:false}).reason,/mcode login/);
  assert.equal(computerCapability('mcode').acp.toolPolicy.id,'permissionMode');
  for(const permissionMode of ['default','auto','bypassPermissions'])
    assert.equal(computerApproval('mcode',{permissionMode}),permissionMode==='default'?'ask':'auto');
  for(const permissionMode of ['build','guarded','edit','yolo']){
    assert.equal(computerSupport({provider:'zcode',version:'0.18.0',options:{permissionMode}}).compatibility,'pending');
    assert.equal(computerApproval('zcode',{permissionMode}),permissionMode==='yolo'?'auto':'ask');
  }
  for(const permissionMode of ['plan','auto'])
    assert.match(computerSupport({provider:'zcode',version:'0.18.0',options:{permissionMode}}).reason,/权限模式/);
  assert.equal(computerSupport({provider:'acp-fixture',version:'1.2.3'}).compatibility,'pending');
  assert.match(computerSupport({provider:'acp-fixture',version:'1.2.3',options:{permissionMode:'auto'}}).reason,/权限模式/);
  assert.equal(computerCapability('ollama').approveInspect,true);
  assert.equal(computerApproval('ollama',{permissionMode:'yolo'}),'ask');
  for(const version of ['0.40.24','0.40.25','0.41.0'])
    assert.deepEqual(computerSupport({provider:'ollama',version}),{supported:false,reason:'Ollama 在星港中不能修改文件，因此不能操作电脑。'});
  assert.equal(computerSupport({provider:'grok',version:'grok 1.0.92 (b06756fd6256)'}).compatibility,'verified');
  assert.equal(computerSupport({provider:'grok',version:'1.0.92',options:{permissionMode:'auto'}}).supported,false);
});

test('Maa gestures use only the active MCP identity and controls-only profiles limit drag to non-pixel targets',()=>{
  for(const id of ['antigravity','codebuddy','qwen','qoder','qodercn','kimi','copilot','grok','opencode','mcode']){
    const profile=computerCapability(id).acp;
    for(const mode of ['image','controls']){
      const line=profile.toolAddress('fixture',mode);
      assert.ok(line.includes('computer_scroll'),id);
      assert.ok(line.includes('computer_drag'),id);
      if(mode==='controls')assert.match(line,/不接受坐标拖动/,id);
    }
  }
  const server='starport_redacted_0123456789abcdef';
  for(const name of ['computer_scroll','computer_drag','computer_press_key']){
    const tool='mcp__'+server+'__'+name;
    const rawInput={snapshot:'secret',x:3,y:4};
    for(const [provider,event] of [
      ['claude',{name:tool,rawInput}],['qwen',{_meta:{toolName:tool},rawInput}],
      ['antigravity',{rawInput:{ServerName:server,ToolName:name,Arguments:rawInput}}],
      ['codebuddy',{title:'DeferExecuteTool',rawInput:{toolName:tool,params:rawInput}}],
      ['acp',{title:tool,rawInput}],
    ])assert.deepEqual(exactComputerToolIdentity(event,provider),{server,name,input:rawInput});
    assert.deepEqual(exactComputerToolIdentity({title:server+'-'+name},'copilot'),{server,name});
    assert.equal(exactComputerToolIdentity({name:tool+'_other',rawInput},'claude'),null);
  }
});

test('Copilot and Grok permission matches require a native server-qualified tool',()=>{
  const server='starport_redacted_0123456789abcdef',target={server,name:'computer_write_text'};
  assert.deepEqual(exactComputerToolIdentity({title:server+'-computer_write_text'},'copilot'),target);
  assert.equal(exactComputerToolIdentity({title:'computer_write_text'},'copilot'),null);
  const input={variant:'UseTool',tool_name:server+'__computer_write_text',tool_input:privateInput};
  const meta={'x.ai/tool':{name:'use_tool'}};
  assert.deepEqual(exactComputerToolIdentity({rawInput:input,_meta:meta},'grok'),{...target,input:privateInput});
  assert.equal(exactComputerToolIdentity({rawInput:input},'grok'),null);
  assert.equal(exactComputerToolIdentity({rawInput:{...input,tool_name:'computer_write_text'},_meta:meta},'grok'),null);
});

test('ACP authorization resolves empty options from native state and honors text-only model metadata',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'starport-acp-defaults-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const log=join(dir,'methods.log'),runtime={command:process.execPath,prefixArgs:[acpFixture],env:{
    STARPORT_COMPUTER_ACP_CASE:'standard-selection',STARPORT_COMPUTER_ACP_COMPAT_LOG:log,
  }};
  const runner=new Runner({setting:(_key,fallback)=>fallback},{identity:()=> 'fixture-runtime',resolve:()=>runtime},()=>{});
  const qwen=computerCapability('qwen');
  runner.computerCapability=()=>({...qwen,verifiedVersions:['1.2.4'],acp:{...qwen.acp,args:['acp'],launchArgs:[]}});
  const options={model:'',permissionMode:''},probe={version:'1.2.4',runtimeId:'fixture-runtime'};
  const resolved=(await runner.computerAcpOptions('qwen',probe,options)).options;
  assert.equal(resolved.model,'fixture-model');
  assert.equal(resolved.computerNativeModel,'fixture-model');
  assert.equal(resolved.permissionMode,'auto');
  assert.equal(resolved.computerNativeMode,'auto');
  assert.equal(resolved.computerObservation,'controls');
  assert.equal(await readFile(log,'utf8'),'initialize\nsession/new\n');
});

test('ACP image transport alone leaves unknown models in controls mode',async()=>{
  const provider='qwen',base=computerCapability(provider),options={model:'fixture-model',permissionMode:'default'};
  for(const [scenario,visionModels,expected] of [['unknown',undefined,'controls'],['unknown',['fixture-model'],'image'],
    ['vision',undefined,'image'],['text',['fixture-model'],'controls']]){
    const runtime={command:process.execPath,prefixArgs:[acpFixture],env:{STARPORT_COMPUTER_ACP_CASE:'standard-selection-'+scenario}};
    const runner=new Runner({setting:(_key,fallback)=>fallback},{identity:()=> 'fixture',resolve:()=>runtime},()=>{});
    runner.computerCapability=()=>({...base,verifiedVersions:['1.2.4'],visionModels,acp:{...base.acp,args:['acp'],launchArgs:[]}});
    const result=await runner.computerAcpOptions(provider,{version:'1.2.4',runtimeId:'fixture'},options);
    assert.equal(result.options.computerObservation,expected);
  }
});

const customFixture=fileURLToPath(new URL('./fixtures/custom-acp-computer.mjs',import.meta.url));
test('custom ACP checks are explicit and cached per runtime and model, and cannot be forged in raw options',async t=>{
  const workspace=await mkdtemp(join(tmpdir(),'starport-custom-cua-'));
  t.after(()=>rm(workspace,{recursive:true,force:true}));
  const log=join(workspace,'methods.log'),provider='acp-fixture';
  const runtime={command:process.execPath,prefixArgs:[customFixture,'check',log],acpArgs:[]};
  let runtimeId='original';
  const runner=new Runner({setting:(_key,fallback)=>fallback},{identity:()=>runtimeId,resolve:()=>runtime},()=>{});
  const options={permissionMode:'default',model:'demo-model'};
  const check=(retry=false)=>runner.computerAcpOptions(provider,{version:'build-9',runtimeId},options,null,{retry});
  assert.equal((await check()).failure.retryable,true);
  await assert.rejects(readFile(log,'utf8'),{code:'ENOENT'});
  await Promise.all([check(true),check(true)]);
  const checked=(await check()).options;
  const valid=raw=>runner.computerRuntimeSupport(provider,{version:'build-9',runtimeId},raw).supported;
  assert.equal(valid(checked),true);
  assert.equal(valid(JSON.parse(JSON.stringify(checked))),false);
  const {imageCheckId}=runner.computerRuntimeSupport(provider,{runtimeId},checked);
  assert.ok(imageCheckId);
  const methods='initialize\nsession/new\nsession/close\nsession/delete\n';
  assert.equal(await readFile(log,'utf8'),methods);
  runtimeId='updated';
  assert.equal(valid(checked),false);
  assert.equal((await check()).failure.retryable,true);
  assert.equal((await runner.computerAcpOptions(provider,{runtimeId},options,null,{retry:true,imageCheckId})).failure.supported,false);
  await check(true);
  options.model='alternate';
  assert.equal((await check()).failure.retryable,true);
  assert.equal(valid((await check(true)).options),true);
  assert.equal(await readFile(log,'utf8'),methods.repeat(2)+methods.replace('session/close','session/set_config_option\nsession/close'));
  assert.equal(runner.computerRuntimeSupport(provider,{version:'1.2.4',runtimeId},options).supported,false);
});

test('custom ACP denies missing identity, read-only policy, unconfirmed switches and unsupported protocol',async()=>{
  const provider='acp-demo';
  for(const [scenario,reason] of [['unknown-model',/当前模型/],['plan',/询问模式/],['readonly',/询问模式/],
    ['missing-mode',/询问模式/],['no-write',/询问模式/],['sandbox-on',/询问模式/],['child-on-open',/子任务/],
    ['switch-failed',/当前模型/],['foreign-config',/未确认所选/],['readonly-config',/未确认所选/],
    ['v2',/ACP v1/],['login',/未登录/]]){
    const runtime={command:process.execPath,prefixArgs:[customFixture,scenario],acpArgs:[]};
    const runner=new Runner({setting:(_key,fallback)=>fallback},{identity:()=>scenario,resolve:()=>runtime},()=>{});
    const options=scenario==='switch-failed'||scenario.endsWith('-config')?{model:'alternate'}:{};
    const result=await runner.computerAcpOptions(provider,{runtimeId:scenario},options,null,{retry:true});
    assert.match(result.failure.reason,reason,scenario);
    await runner.close();
  }
});

test('custom ACP vision check requires a fresh local request and rejects child output even when the digits match',async t=>{
  const provider='acp-demo',probe={runtimeId:'image-child'};
  const runtime={command:process.execPath,prefixArgs:[customFixture,probe.runtimeId],acpArgs:[]};
  const runner=new Runner({setting:(_key,fallback)=>fallback},{identity:()=>probe.runtimeId,resolve:()=>runtime},()=>{});
  t.after(()=>runner.close());
  const check=imageCheckId=>runner.computerAcpOptions(provider,probe,{},null,{retry:true,imageCheckId});
  const {options}=await check();
  const support=()=>runner.computerRuntimeSupport(provider,probe,options);
  const {imageCheckId}=support();
  assert.ok(imageCheckId);
  assert.match((await check('not-a-check')).failure.reason,/检测状态已变更/);
  assert.equal(support().imageCheckId,imageCheckId);
  const [first,duplicate]=await Promise.all([check(imageCheckId),check(imageCheckId)]);
  assert.match(first.failure.reason,/子任务/);
  assert.match(duplicate.failure.reason,/检测状态已变更/);
  assert.equal(support().supported,false);
});

test('Copilot resolves an empty tool policy in the selected native work mode',async t=>{
  const workspace=await mkdtemp(join(tmpdir(),'starport-copilot-cua-'));
  t.after(()=>rm(workspace,{recursive:true,force:true}));
  const log=join(workspace,'methods.log'),provider='copilot',runtimeId='copilot-fixture';
  const runtime={command:process.execPath,prefixArgs:[acpFixture],env:{
    STARPORT_COMPUTER_ACP_CASE:'copilot-selection',STARPORT_COMPUTER_ACP_COMPAT_LOG:log,
  }};
  const runner=new Runner({setting:(_key,fallback)=>fallback},{identity:()=>runtimeId,resolve:()=>runtime},()=>{});
  const profile=computerCapability(provider);
  runner.computerCapability=()=>({...profile,verifiedVersions:['1.0.121']});
  const probe={runtimeId,version:'1.0.121'};
  const resolved=(await runner.computerAcpOptions(provider,probe,{permissionMode:'autopilot',allowAll:''})).options;
  assert.equal(resolved.computerToolPolicy,'on');
  assert.equal(resolved.computerNativeModel,'auto');
  assert.equal(await readFile(log,'utf8'),'initialize\nsession/new\nsession/set_config_option\n');
  const explicit=(await runner.computerAcpOptions(provider,probe,{permissionMode:'autopilot',allowAll:'off'})).options;
  assert.equal(explicit.computerToolPolicy,'off');
});

test('computer target detects compatible ACP builds in the background and invalidates the cache on update',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'starport-computer-compat-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const log=join(dir,'rpc.log');
  const runtime={command:process.execPath,prefixArgs:[acpFixture],
    env:{STARPORT_COMPUTER_ACP_COMPAT_LOG:log,STARPORT_COMPUTER_ACP_CASE:'compat-clean'}};
  const chat={provider:'codebuddy',workspace:dir};
  let fingerprint='first';
  const registry={resolve:()=>runtime,identity:()=>fingerprint,
    probe:async()=>({installed:true,version:'2.191.3',runtimeId:fingerprint})};
  let completed=Promise.withResolvers();
  const runner=new Runner({chat:()=>chat,setting:(_key,fallback)=>fallback},registry,event=>{
    if(event==='plugin-event')completed.resolve();
  });
  runner.directChatTarget=source=>source;
  runner.turnOptions=()=>({options:{permissionMode:'default',model:'hy4std'}});
  const check=()=>runner.computerTarget('test',{});
  for(const result of await Promise.all([check(),check()]))assert.equal(result.checking,true);
  await completed.promise;
  const target=await check();
  assert.equal(target.supported,true);
  assert.equal(target.compatibility,'compatible');
  assert.equal(target.binding.compatibility,'compatible');
  assert.equal(await readFile(log,'utf8'),'initialize\nsession/new\n');
  fingerprint='updated';
  runtime.env.STARPORT_COMPUTER_ACP_CASE='bad-protocol';
  completed=Promise.withResolvers();
  assert.equal((await check()).checking,true);
  await completed.promise;
  const updated=await check();
  assert.equal(updated.supported,false);
  assert.match(updated.reason,/ACP 协议或 HTTP MCP 能力不匹配/);
  assert.equal(await readFile(log,'utf8'),'initialize\nsession/new\ninitialize\n');
  fingerprint='isolation-changed';
  runtime.env.STARPORT_COMPUTER_ACP_CASE='bad-isolation';
  completed=Promise.withResolvers();
  assert.equal((await check()).checking,true);
  await completed.promise;
  assert.match((await check()).reason,/原生隔离回报缺失或冲突/);
  assert.equal(await readFile(log,'utf8'),'initialize\nsession/new\ninitialize\ninitialize\n');
  for(const scenario of ['missing-isolation','conflicting-isolation']){
    fingerprint=scenario;
    runtime.env.STARPORT_COMPUTER_ACP_CASE=scenario;
    completed=Promise.withResolvers();
    assert.equal((await check()).checking,true);
    await completed.promise;
    const target=await check();
    assert.equal(target.supported,false);
    assert.equal(target.compatibility,'pending');
    assert.match(target.reason,/原生隔离回报缺失或冲突/);
  }
});

test('only interrupted Claude checks can be reset for the same runtime',()=>{
  const settings=new Map();
  const store={setting:(key,fallback)=>settings.get(key)??fallback,setSetting:(key,value)=>settings.set(key,value)};
  const registry={identity:()=> 'runtime'};
  const provider='claude',probe={runtimeId:'runtime',version:'2.1.337'},options={permissionMode:'default'};
  let runner=new Runner(store,registry,()=>{});
  const state=retry=>runner.computerRuntimeSupport(provider,probe,options,null,{retry});
  const pending=runner.claudeComputerCheck(state().checkKey);
  assert.equal(pending.begin(),true);
  assert.equal(state(true).checking,true);
  assert.throws(()=>pending.begin(),{code:'computer_authorization_changed'});
  runner=new Runner(store,registry,()=>{});
  assert.equal(state().retryable,true);
  const check=runner.claudeComputerCheck(state(true).checkKey);
  assert.equal(check.begin(),true);
  check.finish('unknown');
  assert.equal(state().retryable,true);
  const repeat=runner.claudeComputerCheck(state(true).checkKey);
  assert.equal(repeat.begin(),true);
  repeat.finish('abnormal');
  assert.equal(state(true).supported,false);
  assert.equal(state(true).retryable,undefined);
  assert.match(state(true).reason,/模型用量/);
  assert.equal(runner.computerRuntimeSupport(provider,{...probe,version:'2.1.339'},options,null).compatibility,'pending');
});

test('host MCP publishes an HTTP header without an environment entry and supports a compact agy name',async t=>{
  const signal=new AbortController();
  const server=await openTurnMcp('computer-use',{transport:'headers',tools:[],call(){throw Error('no execution');}},signal.signal);
  t.after(()=>signal.abort());
  assert.equal(server.env,undefined);
  assert.equal(server.envKey,undefined);
  const headers=Object.fromEntries(server.http.headers.map(({name,value})=>[name,value]));
  assert.match(headers.Authorization,/^Bearer [a-f0-9]{64}$/);
  assert.equal((await fetch(server.url,{method:'POST'})).status,403);
  const compact=await openTurnMcp('computer-use',{transport:'headers',compactName:true,tools:[]},signal.signal);
  const qualified='mcp__'+compact.name+'__computer_write_text';
  assert.ok(qualified.length<64);
  assert.deepEqual(exactComputerToolIdentity({title:'{}',rawInput:privateInput,_meta:{toolName:qualified}},'qwen'),
    {server:compact.name,name:'computer_write_text',input:privateInput});
  assert.equal(exactComputerToolIdentity({title:qualified,rawInput:privateInput,_meta:{toolName:'other'}},'qwen'),null);
  const wrapped={title:'Mcp',_meta:{qoder:{toolName:'mcp_call'}},rawInput:{toolName:qualified,params:privateInput}};
  assert.deepEqual(exactComputerToolIdentity(wrapped,'qoder'),{server:compact.name,name:'computer_write_text',input:wrapped.rawInput});
  assert.equal(exactComputerToolIdentity({...wrapped,_meta:{qoder:{toolName:'Agent'}}},'qoder'),null);
  assert.deepEqual(computerToolIdentity({name:qualified,args:privateInput}),{
    server:compact.name,name:'computer_write_text',input:privateInput,
  });
  assert.ok(computerToolIdentity({name:'foreign_'+qualified,args:privateInput}));
  assert.equal(exactComputerToolIdentity({name:'foreign_'+qualified,args:privateInput},'claude'),null);
  assert.equal(exactComputerToolIdentity({rawInput:{ServerName:compact.name,ToolName:'prefix_computer_write_text',Arguments:privateInput}},'antigravity'),null);
});

test('ACP mount without tools/list revokes the endpoint and never sends a prompt or retries unmounted',async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'starport-acp-mount-missing-'));
  const log=join(cwd,'methods.log'),controller=new AbortController();
  const mount=await openTurnMcp('computer-use',{transport:'headers',requireAcpDiscovery:true,
    computer:true,tools:[],call(){assert.fail('Nothing can execute without discovery');}},controller.signal);
  t.after(async()=>{controller.abort();await rm(cwd,{recursive:true,force:true});});
  const capability={path:'acp',modes:['default'],verifiedVersions:['1.2.3'],acp:{args:['acp']}};
  await assert.rejects(runAcp({provider:'fixture-acp',capability,cwd,
    runtime:{command:process.execPath,prefixArgs:[acpFixture],env:{
      STARPORT_COMPUTER_ACP_CASE:'standard-mount-missing',STARPORT_COMPUTER_ACP_COMPAT_LOG:log,
    }},options:{model:'fixture-model',permissionMode:'default'},authorizedModel:'fixture-model',
    prompt:'must not be sent',turnMcp:mount,signal:controller.signal,emit(){},setControl(){}}),
  error=>error.code==='computer_authorization_changed'&&error.beforeLaunch&&/工具发现/.test(error.message));
  assert.equal(await readFile(log,'utf8'),'initialize\nsession/new\n');
  assert.equal(await mount.confirmAcpMount(),false);
});

test('ACP discovery requires both authenticated RPCs and gates calls before confirmation',async t=>{
  const abort=new AbortController();t.after(()=>abort.abort());
  let executed=0;
  const endpoint=await openTurnMcp('computer-use',{transport:'headers',requireAcpDiscovery:true,tools:[],call(){executed++;return {content:[]};}},abort.signal);
  const headers={...Object.fromEntries(endpoint.http.headers.map(h=>[h.name,h.value])),Accept:'application/json, text/event-stream','Content-Type':'application/json'};
  const rpc=async (method,params)=>await (await fetch(endpoint.url,{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})})).json();
  const checking=endpoint.confirmAcpMount();
  await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'fixture',version:'1'}});
  assert.equal((await rpc('tools/call',{name:'fixture'})).error.code,-32000);
  assert.equal(executed,0);
  await rpc('tools/list',{});
  assert.equal(await checking,true);
  await rpc('tools/call',{name:'fixture'});
  assert.equal(executed,1);
});

test('driver readiness precedes endpoint delivery and stop revokes it during startup',async()=>{
  const abort=new AbortController();
  let begin,finish,closed=false;
  const waiting=new Promise(resolve=>begin=resolve);
  const startup=new Promise(resolve=>finish=resolve);
  const opening=openTurnMcp('computer-use',{transport:'headers',tools:[],ready(){begin();return startup;},close(){closed=true;}},abort.signal);
  const settled=assert.rejects(opening,/已撤销/);
  await waiting;
  abort.abort();
  assert.equal(closed,true);
  finish();
  await settled;
});

test('Claude releases prompt only after control mount, retains SDK servers, denies subagent and old tools',async()=>{
  const events=[],decisions=[];
  const token='PrivateFixtureTokenNotForArgv';
  const fixture={name,computer:true,http:{url:'http://127.0.0.1:7/mcp',name,headers:[{name:'Authorization',value:'Bearer '+token}]}};
  let receiveMount;
  const mount=new Promise(resolve=>receiveMount=resolve);
  let blocked=true,promptConsumed=false;
  const run=runClaude({turnMcp:fixture,runtime:{command:process.execPath,prefixArgs:[]},options:{permissionMode:'default'},authorizedModel:claudeModel,
    contextTools:{definitions:[]},prompt:'synthetic',cwd:process.cwd(),emit:event=>events.push(event),setControl(){},
    makeQuery({prompt,options}){
      assert.equal(options.mcpServers[name],undefined);
      assert.doesNotMatch(JSON.stringify(options.env),new RegExp(token));
      assert.ok(options.disallowedTools.includes('Agent'));
      assert.ok(!options.disallowedTools.includes('Bash'));
      const input=prompt[Symbol.asyncIterator]();
      const queued=input.next().then(value=>{promptConsumed=true;return value;});
      return {close(){},async setMcpServers(all){
        assert.ok(all.starport_context&&all.starport_thinking);
        assert.equal(all[name].headers.Authorization,'Bearer '+token);
        await mount;blocked=false;return {added:[name],errors:{}};
      },async mcpServerStatus(){return [{name,status:'connected'}];},async *[Symbol.asyncIterator](){
        const probe=(await queued).value;
        assert.equal(blocked,false);assert.notEqual(probe.message.content,'synthetic');
        assert.equal((await options.hooks.UserPromptSubmit[0].hooks[0]({prompt:probe.message.content})).decision,'block');
        yield {type:'system',subtype:'init',model:claudeModel,permissionMode:'default',user_message_uuids:[probe.uuid]};
        yield claudeProbeResult(probe.uuid);
        const first=(await input.next()).value;
        assert.equal(first.message.content,'synthetic');
        assert.deepEqual(await options.hooks.UserPromptSubmit[0].hooks[0]({prompt:first.message.content}),{});
        const opts={signal:new AbortController().signal,toolUseID:'fixture-call'};
        decisions.push(await options.canUseTool(toolName,privateInput,opts));
        yield {...first,isReplay:true};
        decisions.push(await options.canUseTool(toolName,privateInput,{...opts,agentID:'child'}));
        decisions.push(await options.canUseTool(toolName.replace('0123456789ab','87654321abcd'),privateInput,opts));
        decisions.push(await options.canUseTool(toolName,privateInput,opts));
        yield {type:'result',subtype:'success',result:'done'};
      }};
    }});
  await tick();assert.equal(promptConsumed,false);receiveMount();await tick();
  await run;
  assert.ok(!events.some(row=>row.type==='approval'));
  assert.deepEqual(decisions.map(row=>row.behavior),['deny','deny','deny','allow']);
  assert.doesNotMatch(JSON.stringify(events),/PRIVATE_CANARY/);
});

for(const scenario of ['different-init','missing-init','unrelated-init','unblocked-probe','nonzero-probe','early-usage','second-init','drift'])test(`Claude revokes computer access on ${scenario}`,{timeout:10000},async()=>{
  const events=[],closures=[],compatibilityChecks=[];
  const afterProbe=['second-init','drift'].includes(scenario);
  let actualInput,postProbe;
  await assert.rejects(runClaude({runtime:{command:process.execPath,prefixArgs:[]},options:{permissionMode:'default'},
    authorizedModel:claudeModel,turnMcp:{name,computer:true,http:{url:'http://127.0.0.1:7/mcp',name,headers:[]},
      close(reason){closures.push(reason);}},
    claudeCompatibilityCheck:{begin(){compatibilityChecks.push('started');return true;},finish(ok){compatibilityChecks.push(ok);}},
    prompt:'private user prompt',cwd:process.cwd(),emit:event=>events.push(event),setControl(){},
    makeQuery({prompt,options}){
      const input=prompt[Symbol.asyncIterator]();
      return {close(){},async setMcpServers(){return {added:[name],errors:{}};},
        async mcpServerStatus(){return [{name,status:'connected'}];},async *[Symbol.asyncIterator](){
          const probe=(await input.next()).value;
          if(scenario!=='unblocked-probe')await options.hooks.UserPromptSubmit[0].hooks[0]({prompt:probe.message.content});
          postProbe=input.next();
          const init={type:'system',subtype:'init',model:claudeModel,permissionMode:'default'};
          if(scenario!=='missing-init')yield {...init,model:scenario==='different-init'?'claude-sonnet':claudeModel,
            user_message_uuids:[scenario==='unrelated-init'?'other-turn':probe.uuid]};
          if(scenario==='early-usage')yield {type:'stream_event',user_message_uuid:probe.uuid,
            event:{type:'message_start',message:{model:claudeModel,usage:{input_tokens:1}}}};
          const result=claudeProbeResult(probe.uuid);
          if(scenario==='nonzero-probe')result.usage.input_tokens=1;
          yield result;
          if(!afterProbe)return;
          actualInput=(await postProbe).value.message.content;
          if(scenario==='second-init')yield {...init,model:'claude-sonnet'};
          else yield {type:'stream_event',event:{type:'message_start',message:{model:'claude-sonnet'}}};
        }};
    }
  }),error=>error.code==='computer_authorization_changed'&&error.beforeLaunch===!afterProbe);
  assert.deepEqual(closures,['revoke']);
  assert.deepEqual(compatibilityChecks,['started',afterProbe?'passed':['nonzero-probe','early-usage'].includes(scenario)?'abnormal':scenario==='unblocked-probe'?'unblocked':'unknown']);
  assert.equal(actualInput,afterProbe?'private user prompt':undefined);
  if(!afterProbe)assert.equal((await postProbe).done,true);
  assert.doesNotMatch(JSON.stringify(events),/private user prompt|claude-sonnet/);
});

test('redacts partial Claude input and historical Claude, agy and deferred ACP fields',()=>{
  const state={computerTurn:true},historyDate='2026-12-18T03:00:00.000Z';
  const tool={type:'tool_use',name:toolName,id:'write-call',input:privateInput};
  const completion={type:'user',message:{content:[{type:'tool_result',tool_use_id:tool.id,content:[
    {type:'text',text:'PRIVATE_CANARY'},{type:'image',source:{type:'base64',data:'PRIVATE_CANARY'}}]}]}};
  const parsed=[
    ...parseClaudeEvent({type:'stream_event',event:{type:'content_block_start',index:0,content_block:tool}},state),
    ...parseClaudeEvent({type:'stream_event',event:{type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:'PRIVATE_CANARY'}}},state),
    ...parseClaudeEvent(completion,state),
    ...parseClaudeEvent({type:'result',subtype:'success',permission_denials:[{tool_name:toolName,tool_use_id:tool.id,tool_input:privateInput}]},state),
    ...parseClaudeEvent({type:'result',subtype:'error_during_execution',is_error:true,errors:['PRIVATE_CANARY']},state),
    ...parseClaudeEvent({type:'system',subtype:'task_started',task_id:'task',description:'PRIVATE_CANARY'},state),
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
  assert.equal(isAuthorizedComputerTool(wrapped,{name,computer:true},true),false);
  assert.equal(isAuthorizedComputerTool(wrapped,null),false);
});

test('ACP handles wrapped approval, rejection, child calls and an unmounted old tool across load',async()=>{
  for(const scenario of ['allow','deny','child','child-envelope','stale','prefixed','model-switch','model-wrong','model-error','model-mismatch','model-unknown','undiscovered']){
    const events=[];
    const runtime={command:process.execPath,prefixArgs:[acpFixture],env:{STARPORT_COMPUTER_ACP_CASE:scenario}};
    const fixture={name,computer:true,http:{url:'http://127.0.0.1:7/mcp',name,headers:[{name:'Authorization',value:'fixture-header-private'}]},
      confirmAcpMount:async()=>scenario!=='undiscovered',close(){}};
    const result=runAcp({runtime,provider:'codebuddy',options:{model:'hy4std',permissionMode:'default'},authorizedModel:'hy4std',session:'fixture-session',prompt:'synthetic',cwd:process.cwd(),
      turnMcp:scenario==='stale'?undefined:fixture,setControl(){},emit:event=>events.push(event)});
    if(['child','model-wrong','model-error','model-mismatch','model-unknown','undiscovered'].includes(scenario)){
      await assert.rejects(result,error=>error.code==='computer_authorization_changed'&&!error.message.includes('PRIVATE_CANARY'));
      continue;
    }
    await result;
    assert.ok(!events.some(row=>row.type==='approval'));
    assert.doesNotMatch(JSON.stringify(events),/PRIVATE_CANARY/);
    assert.equal(events.find(event=>event.item?.kind==='thinking')?.delta,scenario==='stale'?'ordinary thought':undefined);
    assert.equal(events.find(row=>row.type==='final-answer')?.text,
      ['allow','deny','model-switch'].includes(scenario)?'approve':scenario==='stale'?'ordinary checkpointreject':'reject');
  }
});

test('an isolated Claude iterator error omits raw native text',async()=>{
  const events=[];
  await assert.rejects(runClaude({runtime:{command:process.execPath,prefixArgs:[]},options:{permissionMode:'default'},
    turnMcp:{name,computer:true,http:{url:'http://127.0.0.1:7/mcp',name,headers:[]}},
    prompt:'synthetic',cwd:process.cwd(),emit:event=>events.push(event),setControl(){},
    makeQuery(){return {close(){},async setMcpServers(){return {added:[name],errors:{}};},
      async mcpServerStatus(){return [{name,status:'connected'}];},async *[Symbol.asyncIterator](){
        throw new Error('native PRIVATE_CANARY');
      }};}
  }),error=>/Claude/.test(error.message)&&!/PRIVATE_CANARY/.test(error.message));
  assert.doesNotMatch(JSON.stringify(events),/PRIVATE_CANARY/);
});

test('delayed old CodeBuddy tool fragments stay off every SSE frame and intermediate SQLite rows',{timeout:12000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'starport-codebuddy-fragments-'));
  const sampled=join(root,'checkpoint-sampled');
  const runtime={command:process.execPath,prefixArgs:[acpFixture],env:{
    STARPORT_COMPUTER_ACP_CASE:'stale',STARPORT_COMPUTER_ACP_SAMPLED:sampled,
  }};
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
