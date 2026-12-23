import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createHub } from '../src/server.mjs';

const edge=process.env.STARPORT_TEST_BROWSER||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const screenshots=process.env.STARPORT_ACP_SCREENSHOTS;
const fixture=fileURLToPath(new URL('./fixtures/custom-acp-cli.mjs',import.meta.url));

async function until(check,label,timeout=9000){
  const end=Date.now()+timeout;
  do {
    if(await check())return;
    await delay(40);
  }while(Date.now()<end);
  assert.fail(label);
}

test('Edge manages multiple custom ACP tools across settings, composer and companion gears',{
  skip:!existsSync(edge)&&'Edge required',timeout:75000
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'starport-acp-browser-'));
  const browser=join(dir,'edge');
  const env={...process.env};
  for(const key of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_STATE_HOME','XDG_CACHE_HOME'])
    process.env[key]=dir;
  const hub=createHub({dataDir:join(dir,'data'),port:0});
  // A stubbed ACP registry whose one agent is "installed" as the node on the test PATH.
  const registryPlatforms=['darwin-aarch64','darwin-x86_64','linux-aarch64','linux-aarch64-musl','linux-x86_64','linux-x86_64-musl','windows-aarch64','windows-x86_64'];
  hub.registry.acpRegistry.fetch=async()=>({ok:true,text:async()=>JSON.stringify({version:'1.0.0',agents:[{id:'fixture-agent',name:'Fixture Agent',
    version:'2.0.0',description:'Registry test agent',distribution:{binary:Object.fromEntries(registryPlatforms.map(key=>[key,
      {archive:'https://example.com/a.zip',cmd:'./node',args:[fixture,'browser']}]))}}]})});
  hub.registry.searchPath={current:()=>dirname(process.execPath),refresh:async()=>{}};
  const realProbe=hub.registry.probe.bind(hub.registry);
  const local=new Set(['opencode','copilot']);
  hub.registry.probe=(id,...rest)=>id.startsWith('acp-')||local.has(id)?realProbe(id,...rest):
    Promise.resolve({...hub.registry.definition(id),installed:id==='codex',statusLabel:'Fixture',version:''});
  let child,exited,socket;
  t.after(async()=>{
    socket?.close();
    if(child?.exitCode===null)child.kill();
    await exited;
    await hub.close();
    await rm(dir,{recursive:true,force:true,maxRetries:15,retryDelay:200});
  });
  const appPort=await hub.listen();
  assert.notEqual(appPort,3210);
  const origin='http://127.0.0.1:'+appPort;
  child=spawn(edge,['--headless=new', '--mute-audio','--remote-debugging-port=0','--no-first-run','--disable-background-networking',
    '--disable-gpu','--no-sandbox','--user-data-dir='+browser,'about:blank'],{stdio:'ignore',windowsHide:true,env});
  exited=once(child,'exit');
  let port;
  await until(async()=>{
    try{port=Number((await readFile(join(browser,'DevToolsActivePort'),'utf8')).split('\n')[0]);}catch{}
    return port;
  },'Edge did not start');
  const pages=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  socket=new WebSocket(pages.find(page=>page.type==='page').webSocketDebuggerUrl);
  await once(socket,'open',{signal:AbortSignal.timeout(5000)});
  let sequence=0;
  const pending=new Map();
  socket.onmessage=event=>{
    const response=JSON.parse(event.data);
    pending.get(response.id)?.(response);
  };
  const call=(method,params)=>new Promise((resolve,reject)=>{
    const id=++sequence;
    const timer=setTimeout(()=>{pending.delete(id);reject(Error('DevTools timeout: '+method));},5000);
    pending.set(id,response=>{
      clearTimeout(timer);pending.delete(id);
      if(response.error)reject(Error(response.error.message));else resolve(response.result);
    });
    socket.send(JSON.stringify({id,method,params}));
  });
  const evaluate=async expression=>{
    const result=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
    if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);
    return result.result.value;
  };
  const click=selector=>evaluate('document.querySelector('+JSON.stringify(selector)+').click()');
  const text=selector=>evaluate('document.querySelector('+JSON.stringify(selector)+')?.textContent');
  const fill=(selector,values)=>evaluate('Object.entries('+JSON.stringify(values)+').forEach(([name,value])=>{document.querySelector('+
    JSON.stringify(selector)+'+" [name="+name+"]").value=value;})');
  const viewport=(width,height,mobile=false)=>call('Emulation.setDeviceMetricsOverride',{width,height,mobile,deviceScaleFactor:1});
  const capture=async name=>{
    if(!screenshots)return;
    await mkdir(screenshots,{recursive:true});
    const {data}=await call('Page.captureScreenshot',{format:'png'});
    await writeFile(join(screenshots,name+'.png'),Buffer.from(data,'base64'));
  };
  const openSettings=()=>evaluate('StarportSettings.open("connections")');
  const scroll=selector=>evaluate('document.querySelector('+JSON.stringify(selector)+').scrollIntoView({block:"end"})');

  await viewport(1280,850);
  await call('Page.navigate',{url:origin});
  await until(()=>evaluate('document.readyState==="complete" && globalThis.StarportSettings && state.providers.length>=15'),'Workbench did not load');
  await evaluate('applyLanguage("zh"); StarportTheme.set("sea");');
  const checkProviderOrder = async (expression, { ollamaLast = false } = {}) => {
    const names = await evaluate(expression);
    const index = names.indexOf('Qoder CLI');
    assert.deepEqual(names.slice(index, index + 3), ['Qoder CLI', 'Qoder CLI CN', 'MiniMax Code'], expression);
    if (ollamaLast) assert.equal(names.at(-1), 'Ollama', expression);
  };
  await checkProviderOrder('Object.values(StarportUI.PROVIDER_LABELS)', { ollamaLast: true });
  assert.equal(await evaluate('document.querySelectorAll("#welcome-providers .provider-card").length'),0);
  await click('#composer-provider');
  assert.deepEqual(await evaluate('[...document.querySelectorAll("#room-provider-popover > :not(.gear-person)")].map(node => node.className)'),['gear-add']);
  await click('#composer-provider');
  await openSettings();
  await checkProviderOrder('[...document.querySelectorAll("#connection-list h3")].map(el => el.textContent)');
  for(const [id,name] of [['opencode','OpenCode'],['copilot','GitHub Copilot CLI']])
    assert.equal(await text('#connection-list [data-provider='+id+'] h3'),name);

  for(const [name,args,id,version] of [
    ['Orchid Bridge','--stdio "two words"','acp-orchid-bridge','bridge---stdio-two words'],
    ['Cedar Bridge','[]','acp-cedar-bridge','bridge-']
  ]){
    await click('#add-custom-acp');
    await fill('#custom-acp-draft',{name,command:process.execPath,prefixArgs:JSON.stringify([fixture,'browser']),args});
    await click('#custom-acp-draft button[type=submit]');
    // Cold starts probe --version and then fall back to the ACP handshake.
    await until(async()=>await text('#custom-acp-list [data-provider='+id+'] header small')===version,'Custom CLI was not checked: '+name,25000);
  }
  await scroll('#custom-acp-settings');
  await capture('01-connections-zh-sea');
  // Connected tools without a companion appear as shortcuts, never as companion cards.
  const links = '#welcome-providers .welcome-connection-links';
  await until(async()=>(await text(links)).includes('Orchid Bridge') && (await text(links)).includes('Cedar Bridge'),'Connected CLI shortcuts missing');
  assert.doesNotMatch(await text('#welcome-providers .welcome-companion-grid'),/Orchid Bridge|Cedar Bridge/);

  await evaluate('document.querySelector("#settings-dialog").close(); StarportAgentsRoom.openCompanionConfig(null,{initialTab:"gears"});');
  await until(()=>evaluate('[...document.querySelectorAll("#agent-desk-dialog option")].some(option=>option.value==="acp-orchid-bridge")'),'Companion gear picker did not include Orchid');
  await checkProviderOrder(`[...document.querySelector('#agent-desk-dialog option[value="qodercn"]').parentElement.options]
    .filter(option => !option.value.startsWith('acp-') && option.value !== '__add_cli__').map(option => option.textContent.replace(/（未找到）$/, ''))`, { ollamaLast: true });
  assert.equal(await evaluate(`document.querySelector('#agent-desk-dialog option[value="qodercn"]').parentElement.options[
    document.querySelector('#agent-desk-dialog option[value="qodercn"]').parentElement.options.length - 1].value`), '__add_cli__');
  assert.equal(await evaluate('[...document.querySelectorAll("#agent-desk-dialog option")].some(option=>option.value==="acp-cedar-bridge")'),true);
  await evaluate('(() => { const select=[...document.querySelectorAll("#agent-desk-dialog select")].find(select=>[...select.options].some(option=>option.value==="acp-orchid-bridge")); select.value="acp-orchid-bridge"; select.dispatchEvent(new Event("change",{bubbles:true})); })()');
  await until(()=>evaluate('[...document.querySelectorAll("#agent-desk-dialog option")].some(option=>option.textContent==="bridge-small")'),'Companion gear did not load the custom model catalog');
  await capture('02-companion-gears');

  // "+ Add another CLI…" opens the registry, adds the agent and selects it in the same dropdown.
  const pickerSelect='[...document.querySelectorAll("#agent-desk-dialog select")].find(select=>[...select.options].some(option=>option.value==="__add_cli__"))';
  const before=await evaluate(pickerSelect+'.value');
  await evaluate('(() => { const select='+pickerSelect+'; select.value="__add_cli__"; select.dispatchEvent(new Event("change",{bubbles:true})); })()');
  assert.equal(await evaluate(pickerSelect+'.value'),before,'the menu item never stays selected');
  await until(()=>evaluate('document.querySelector("#settings-dialog").open && !!document.querySelector("#acp-registry-panel [data-registry-id=fixture-agent] button")'),'Registry panel did not open');
  assert.equal(await evaluate('document.querySelectorAll("#acp-registry-panel [data-registry-id]").length'),1);
  await capture('02b-acp-registry');
  // A queued close from the previous dialog and a superseded list must not lose the new choice.
  await evaluate(`(() => {
    document.querySelector('#settings-dialog').dispatchEvent(new Event('close'));
    const update=refreshCustomAcp;
    refreshCustomAcp=async id=>{
      refreshCustomAcp=update;
      await update(id);
      state.providers=state.providers.filter(provider=>provider.id!==id);
      StarportUI.syncProviderLabels(state.providers);
    };
  })()`);
  await click('#acp-registry-panel [data-registry-id=fixture-agent] button');
  await until(()=>evaluate('!document.querySelector("#settings-dialog").open && '+pickerSelect+'.value==="acp-fixture-agent"'),'Added registry agent was not selected',25000);
  assert.equal(await evaluate(pickerSelect+'.selectedOptions[0].textContent'),'Fixture Agent');
  await evaluate('refresh()');
  await evaluate('StarportSettings.open("connections")');
  await until(()=>evaluate('!!document.querySelector("#custom-acp-list [data-provider=acp-fixture-agent]")'),'Registry agent missing from custom list');
  await evaluate('document.querySelector("#open-acp-registry").click()');
  await until(async()=>(await text('#acp-registry-panel [data-registry-id=fixture-agent] .acp-registry-action'))==='已添加','Registry row did not show the added state');
  await evaluate('document.querySelector("#settings-dialog").close()');
  await evaluate('StarportUI.closeDialog()');
  await openSettings();
  await evaluate('applyLanguage("en"); StarportTheme.set("port");');
  assert.equal(await text('#add-custom-acp'),'Enter manually');
  assert.equal(await text('#open-acp-registry'),'Add from ACP Registry');
  await click('#custom-acp-list [data-provider=acp-orchid-bridge] summary');
  await fill('#custom-acp-list [data-provider=acp-orchid-bridge]',{name:'Orchid Updated',args:'["--updated"]'});
  await evaluate('document.querySelector("[data-provider=acp-orchid-bridge]").scrollIntoView({block:"start"})');
  assert.equal(await text('[data-provider=acp-orchid-bridge] button[type=submit]'),'Save & check');
  assert.equal(await text('#custom-acp-title'),'Custom ACP CLI');
  await capture('03-edit-en-port');
  await click('#custom-acp-list [data-provider=acp-orchid-bridge] button[type=submit]');
  await until(async()=>await text('#custom-acp-list [data-provider=acp-orchid-bridge] h3')==='Orchid Updated','Custom CLI rename did not refresh');
  await evaluate('state.selected="acp-cedar-bridge"; localStorage.setItem("hub-provider","acp-cedar-bridge"); renderFeatures()');
  await click('#custom-acp-list [data-provider=acp-cedar-bridge] .custom-acp-remove');
  await until(()=>evaluate('document.querySelector("#agent-desk-dialog").open'),'Delete confirmation did not open');
  assert.match(await text('#agent-desk-dialog h2'),/Remove custom ACP CLI/);
  await click('#agent-desk-dialog button[type=submit]');
  await until(()=>evaluate('!document.querySelector("#custom-acp-list [data-provider=acp-cedar-bridge]") && state.selected===null'),'Deletion did not refresh selection');
  assert.equal(await evaluate('localStorage.getItem("hub-provider")'),null);
  assert.equal(await evaluate('Object.hasOwn(StarportUI.PROVIDER_LABELS,"acp-cedar-bridge")'),false);
  await until(async()=>(await text(links)).includes('Orchid Updated'),'Renamed CLI shortcut missing');
  assert.doesNotMatch(await text('#welcome-providers'),/Orchid Bridge/);
  assert.doesNotMatch(await text('#welcome-providers .welcome-companion-grid'),/Orchid Updated/);
  assert.doesNotMatch(await text('#welcome-providers'),/Cedar Bridge/);

  await viewport(420,850,true);
  await evaluate('StarportTheme.set("deep-space");');
  await scroll('#custom-acp-settings');
  assert.equal(await evaluate('document.querySelector("#custom-acp-settings").scrollWidth <= document.querySelector("#custom-acp-settings").clientWidth + 1'),true);
  await capture('04-connections-en-narrow-deep-space');
});
