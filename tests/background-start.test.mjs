import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {guide,prerequisites} from '../apps/background-agent/start.mjs';
import {version} from '../apps/background-agent/version.mjs';
import {createOperator} from '../apps/background-agent/operator.mjs';
import {clientConfig,codexConfig} from '../apps/background-agent/main.mjs';

async function demo(t,connect){
  const app=await guide({trial:connect});
  t.after(app.close);
  const origin=new URL(app.url).origin;
  const get=(path,options)=>fetch(new URL(path,app.url),options);
  const headers={origin,'sec-fetch-site':'same-origin','x-local-demo':'1'};
  const post=(path,opts)=>get(path,{method:'POST',headers,...opts});
  const start=async()=>{
    const res=await post('prepare');
    assert.equal(res.status,200);
    const {location}=await res.json();
    assert.match(location,/^\/[a-f0-9]{40}\/[a-f0-9]{28}\/$/);
    return location;
  };
  return {get,post,start,app,headers};
}

test('the guide offers four local configuration previews without opening a panel or writing client settings',async t=>{
  let trials=0;
  const {get}=await demo(t,()=>{trials++;});
  const root=await get('');
  assert.equal(root.status,200);
  assert.equal(root.headers.get('cache-control'),'no-store');
  const policy=root.headers.get('content-security-policy');
  const nonce=policy.match(/script-src 'self' 'nonce-([^']+)'/)[1];
  const html=await root.text();
  assert.ok(html.includes('<script nonce="'+nonce+'">'));
  assert.ok(html.includes('id="edgeHelp"')&&html.includes("$('edgeHelp').hidden=!edge"));
  const info=await (await get('info')).json();
  assert.equal(info.version,version);
  assert.deepEqual(info.checks,prerequisites().checks);
  assert.equal(info.checks.extension,true);
  for(const [mode,options] of Object.entries({general:{},forms:{formsOnly:true},controls:{controlsOnly:true},ocr:{localOCR:true}})){
    assert.deepEqual(JSON.parse(info.configs[mode].json),clientConfig(options));
    assert.equal(info.configs[mode].toml,codexConfig(options));
  }
  assert.equal(trials,0);
  assert.throws(()=>createOperator({guided:true}),/practice origin/);
});

test('a practice start is local, explicit and bound to the current trial',async t=>{
  const opened=[],actions=[];
  let closeCount=0;
  const {get,post,start,headers}=await demo(t,async callbacks=>{
    opened.push(callbacks);
    callbacks.changed('pairing');
    return {async close(){closeCount++;},async call(name,args){
      actions.push({name,args});
      return {isError:true};
    }};
  });
  for(const invalid of [{},{...headers,origin:'https://example.org'},{...headers,'sec-fetch-site':'cross-site'},
    {...headers,'x-local-demo':'0'}]){
    assert.equal((await post('prepare',{headers:invalid})).status,404);
  }
  assert.equal((await get('prepare')).status,404);
  assert.equal((await post('prepare',{body:'{}'})).status,404);
  assert.equal((await get('/info')).status,404);
  assert.equal(opened.length,0);
  const first=await start();
  assert.equal((await post('prepare')).status,409);
  assert.equal((await post(first+'run')).status,409);
  assert.equal((await get(first+'front')).status,200);
  assert.deepEqual(await (await get(first+'state')).json(),{phase:'pairing',step:0});
  opened[0].changed('ready');opened[0].changed('waiting');
  await delay(0);
  assert.deepEqual(await (await get(first+'state')).json(),{phase:'stopped',step:0});
  assert.equal((await get(first)).status,404);
  const second=await start();
  assert.notEqual(first,second);
  assert.equal((await get(first+'state')).status,404);
  opened[0].changed('ready');
  assert.equal((await post(second+'run')).status,409);
  opened[1].changed('ready');
  assert.equal((await post(first+'run')).status,409);
  assert.equal((await post(second+'run',{body:'{}'})).status,404);
  assert.equal((await post(second+'run')).status,202);
  await delay(0);
  assert.deepEqual(actions,[{name:'computer_inspect',args:{}}]);
  assert.equal((await post(second+'run')).status,409);
  assert.deepEqual(await (await get(second+'state')).json(),{phase:'failed',step:0});
  assert.equal(closeCount,2);
});

test('closing the guide cancels work and releases the panel once, even if a trial is still starting',async t=>{
  let closeCount=0;
  const started=Promise.withResolvers(),release=Promise.withResolvers(),ended=Promise.withResolvers();
  const {post,app}=await demo(t,async()=>{
    started.resolve();
    await release.promise;
    return {async close(){closeCount++;ended.resolve();}};
  });
  const response=post('prepare').catch(()=>{});
  await started.promise;
  await app.close();
  release.resolve();
  await ended.promise;
  await response;
  assert.equal(closeCount,1);
});
