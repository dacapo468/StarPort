import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub } from '../src/server.mjs';
import { scanMobileNetwork } from '../src/mobile-network.mjs';

const filename='api-demo.mjs',id='api-demo';
const source="export const name='api-demo';export const inject=[];export function apply(){}";
const entry=(manifest)=>manifest.plugins.find(plugin=>plugin.id===id);

async function fixture(t){
  const dataDir=await mkdtemp(join(tmpdir(),'starport-user-plugin-api-'));
  const pluginDir=join(dataDir,'builtins');
  await mkdir(pluginDir);
  const opened=[];
  const hub=createHub({dataDir,pluginDir,port:0,mobilePort:0,seedBuiltinWorkbenchCompanions:false,
    mobileOptions:{scan:()=>scanMobileNetwork({WiFi:[{address:'192.168.1.10',internal:false}]}),
      probe:async()=>({magicDns:'host.network.ts.net'})},
    fileActions:{openFolder:async path=>{assert.ok((await stat(path)).isDirectory());opened.push(path);}}});
  t.after(async()=>{await hub.close();await rm(dataDir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+await hub.listen();
  const send=(base,headers,path,method='GET',input)=>fetch(base+path,{method,headers,
    body:input===undefined?undefined:typeof input==='string'?input:JSON.stringify(input)});
  const desktop=(...args)=>send(base,{'X-Hub-Token':hub.token},...args);
  async function pair(){
    const configured=await desktop('/api/mobile/config','PATCH',{enabled:true});
    assert.equal(configured.status,200,await configured.text());
    const {qrSecret}=await (await desktop('/api/mobile/pair-code','POST')).json();
    const remoteBase='http://127.0.0.1:'+hub.mobileServer.address().port;
    const response=await send(remoteBase,{},'/api/mobile/pair','POST',{qrSecret});
    assert.equal(response.status,200,response.status===200?undefined:await response.text());
    const {deviceToken}=await response.json();
    return (...args)=>send(remoteBase,{'X-Starport-Device':deviceToken},...args);
  }
  return {desktop,pair,hub,opened};
}

test('desktop plugin management confirms, activates, opens and removes a user module',async t=>{
  const {desktop,hub,opened}=await fixture(t);
  assert.ok((await desktop('/api/plugins/user/import','POST',{filename,source})).status>=400);
  const paddedSource=source+'/*'+'\t'.repeat(600000)+'*/';
  const escaped=JSON.stringify({filename,source:paddedSource,confirmed:true}).replaceAll('\\t','\\u0009');
  const imported=await desktop('/api/plugins/user/import','POST',escaped);
  assert.equal(imported.status,200);
  const result=await imported.json();
  assert.equal(result.ok,true);
  assert.equal(entry(result.catalog).source,'user');
  assert.equal(entry(result.catalog).enabled,false);
  const enabled=await desktop('/api/plugins/'+id,'PATCH',{enabled:true,confirmed:true});
  assert.equal(enabled.status,200);
  assert.equal(entry((await enabled.json()).catalog).enabled,true);
  const refreshed=await desktop('/api/plugins/user/reload','POST');
  assert.equal(refreshed.status,200);
  assert.deepEqual((await refreshed.json()).failed,[]);
  const toggle=await desktop('/api/plugins/'+id,'PATCH',{enabled:false});
  assert.equal(toggle.status,200);
  assert.equal(entry((await toggle.json()).catalog).enabled,false);
  const open=await desktop('/api/plugins/user/open','POST',{path:'unrelated'});
  assert.deepEqual(await open.json(),{ok:true});
  assert.deepEqual(opened,[hub.plugins.userDir]);
  const removed=await desktop('/api/plugins/user/'+id,'DELETE');
  assert.equal(removed.status,200);
  const remaining=await removed.json();
  assert.equal(entry(remaining.catalog),undefined);
  assert.equal(entry(remaining.manifest),undefined);
});

test('authenticated mobile connections cannot manage plugins or restart the desktop',async t=>{
  const {desktop,pair,opened}=await fixture(t);
  const remote=await pair();
  assert.equal((await remote('/api/plugins/catalog')).status,200);
  for(const [path,method,input] of [
    ['/api/plugins/user/import','POST',{filename,source,confirmed:true}],
    ['/api/plugins/user/open','POST'],
    ['/api/plugins/user/reload','POST'],
    ['/api/plugins/user/'+id,'DELETE'],
    ['/api/plugins/'+id,'PATCH',{enabled:true,confirmed:true}],
    ['/api/runtime/restart','POST'],
    ['/api/window-storage','PUT',{'plugins.enabled':{[id]:true}}],
  ])assert.equal((await remote(path,method,input)).status,403,path);
  assert.equal(opened.length,0);
  assert.equal(entry(await (await desktop('/api/plugins/catalog')).json()),undefined);
});
