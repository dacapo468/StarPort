import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { request } from 'node:http';
import { createHub } from '../src/server.mjs';
import { mobileAddresses, probeTailscale, scanMobileNetwork, validatePublicUrl } from '../src/mobile-network.mjs';
import { createMobileTailscale, mobileCommand } from '../src/mobile-tailscale.mjs';

const interfaceAt = address => [{address,internal:false}];
const scan = () => scanMobileNetwork({
  Mihomo:interfaceAt('198.18.0.1'),
  VMnet1:interfaceAt('192.168.74.1'),
  bogus:interfaceAt('198.19.0.5'),
  Teredo:interfaceAt('10.10.10.5'),
  linkLocal:interfaceAt('169.254.4.2'),
  Backup:interfaceAt('10.10.0.44'),
  WLAN:interfaceAt('192.168.1.183'),
  Tailscale:interfaceAt('100.110.12.5')
});
const probe = async () => ({magicDns:'host.network.ts.net'});
const local = port => 'http://127.0.0.1:'+port;
const json = value => ({body:JSON.stringify(value)});
const wait = (promise,ms=1500) => {
  let timeout;
  return Promise.race([promise,new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('Timed out')),ms);})])
    .finally(()=>clearTimeout(timeout));
};

async function fixture(t,options={}) {
  const dataDir = await mkdtemp(join(tmpdir(),'starport-mobile-'));
  let now=Date.now(), hub, desktop;
  t.after(async()=>{if(hub) await hub.close();await rm(dataDir,{recursive:true,force:true});});
  async function start() {
    hub=createHub({...options,dataDir,port:0,mobilePort:0,mobileOptions:{scan,probe,now:()=>now,...options.mobileOptions}});
    desktop=local(await hub.listen());
  }
  await start();
  return {
    get hub(){return hub;},get desktop(){return desktop;},get remote(){return local(hub.mobileServer.address().port);},
    clockAdvance:ms=>{now+=ms;},
    async restart(){await hub.close();hub=null;await start();},
    desktopApi(path,method='GET',data) {
      return fetch(desktop+'/api/mobile/'+path,{method,headers:{'X-Hub-Token':hub.token},...data===undefined?{}:json(data)});
    }
  };
}

test('selects physical WLAN, retains alternate LAN and discovers Tailscale', () => {
  const network=scan();
  const urls=mobileAddresses(network,3211,{publicUrl:'https://starport.example'});
  assert.deepEqual(urls.lan,{name:'WLAN',ip:'192.168.1.183'});
  assert.deepEqual(urls.otherLanIps,[{name:'Backup',ip:'10.10.0.44'}]);
  assert.deepEqual(urls.urls,['http://192.168.1.183:3211','http://100.110.12.5:3211','https://starport.example']);
  assert.equal(mobileAddresses(network,3211,{lanIp:'10.10.0.44'}).lan.ip,'10.10.0.44');
  assert.equal(validatePublicUrl('https://Starport.Example:443/'),'https://starport.example');
  for (const invalid of ['http://starport.example','https://a:b@starport.example','https://starport.example/path',
    'https://starport.example/?x','https://starport.example/#','https://starport.example\\x']) assert.throws(()=>validatePublicUrl(invalid));
});

test('remote listener is separate, hot switches, rejects rebinding and requires a device even on loopback',async t=>{
  const f=await fixture(t);
  const original=f.hub.server.address();
  assert.equal(original.address,'127.0.0.1');
  assert.equal(f.hub.mobileServer.address(),null);
  const updated=await (await f.desktopApi('config','PATCH',{enabled:true,computerName:'<Phone&">',publicUrl:'https://starport.example'})).json();
  assert.equal(updated.magicDns,'host.network.ts.net');
  assert.equal(f.hub.mobileServer.address().address,'0.0.0.0');
  const remote=f.remote;
  const ping=await (await fetch(remote+'/api/mobile/ping')).json();
  assert.deepEqual(ping,{ok:true,app:'starport-mobile',computerId:updated.computerId,computerName:'<Phone&">'});
  assert.equal((await fetch(remote+'/api/mobile/ping',{headers:{Origin:'https://bad.example'}})).status,403);
  const statusByProxy=host=>new Promise(resolve=>{
    request(remote+'/api/mobile/ping',{headers:{Host:host,Origin:'https://'+host,'X-Forwarded-Proto':'https'}},res=>{
      res.resume();resolve(res.statusCode);
    }).end();
  });
  assert.equal(await statusByProxy('starport.example'),200);
  assert.equal(await statusByProxy(new URL(remote).host),200);
  assert.equal(await statusByProxy('rebind.example'),403);
  assert.equal(await statusByProxy('host.network.ts.net'),200);
  for (const asset of ['/mobile/pair','/mobile/hub','/mobile/hub/','/mobile/hub.js','/mobile/pair.js','/mobile/mobile-pages.css','/mobile/direct.webmanifest','/mobile/icon-180.png','/mobile/icon-maskable-512.png','/mobile/icon.svg']) {
    assert.equal((await fetch(remote+asset)).status,200,asset);
  }
  for (const [path,method] of [['config','GET'],['config','PATCH'],['pair-code','POST'],['pair-code','DELETE'],['devices/id','DELETE']]) {
    assert.equal((await fetch(remote+'/api/mobile/'+path,{method})).status,403);
  }
  for (const asset of ['/','/index.html','/api/state','/api/events','/api/mobile/status-probe','/mobile/remote.html','/app.js','/latex/','/world/']) {
    const denied=await fetch(remote+asset,{headers:{'X-Hub-Token':f.hub.token,Cookie:'hub='+f.hub.token}});
    assert.equal(denied.status,401,asset);
    if (asset.startsWith('/api/')) assert.equal((await denied.json()).code,'DEVICE_AUTH_REQUIRED');
    else assert.doesNotMatch(await denied.text(),/hub-token|HUB_STORAGE/);
  }
  assert.equal((await f.desktopApi('config','PATCH',{enabled:false})).status,200);
  assert.equal(f.hub.mobileServer.address(),null);
  assert.deepEqual(f.hub.server.address(),original);
  assert.equal((await fetch(f.desktop)).status,200);
});

test('a custom public HTTPS origin is the camera QR target when Funnel is off',async t=>{
  const f=await fixture(t);
  const publicUrl='https://starport.example';
  assert.equal((await f.desktopApi('config','PATCH',{enabled:true,publicUrl})).status,200);
  const response=await f.desktopApi('pair-code','POST');
  assert.equal(response.status,201);
  const pairing=await response.json();
  assert.equal(new URL(pairing.link).origin,publicUrl);
  assert.match(pairing.urls[0],/^http:\/\/192\.168\.1\.183:/);
  assert.ok(pairing.urls.includes(publicUrl));
});

test('pairing revocation is local, conditional and idempotent across windows',async t=>{
  const f=await fixture(t);
  await f.desktopApi('config','PATCH',{enabled:true});
  const issue=async requestId=>{
    const response=await f.desktopApi('pair-code','POST',{requestId});
    assert.equal(response.status,201);
    return response.json();
  };
  const revoke=async query=>{
    const response=await f.desktopApi('pair-code?'+query,'DELETE');
    assert.equal(response.status,200);
    return response.json();
  };
  const pair=qrSecret=>fetch(f.remote+'/api/mobile/pair',{method:'POST',...json({qrSecret})});
  const old=await issue('window-a');
  const current=await issue('window-b');
  assert.deepEqual(await revoke('id='+old.id),{ok:true,revoked:false,cancelled:false});
  assert.deepEqual(await revoke('requestId=window-a'),{ok:true,revoked:false,cancelled:true});
  assert.equal(f.hub.mobileLink.pairing.id,current.id);
  const authorized=await pair(current.qrSecret);
  assert.equal(authorized.status,200);
  const {deviceToken}=await authorized.json();

  const next=await issue('window-b-next');
  const denied=await fetch(f.remote+'/api/mobile/pair-code?id='+next.id,{
    method:'DELETE',headers:{'X-Starport-Device':deviceToken}
  });
  assert.equal(denied.status,403);
  assert.equal(f.hub.mobileLink.pairing.id,next.id);
  assert.deepEqual(await revoke('id='+next.id),{ok:true,revoked:true,cancelled:false});
  const expired=await pair(next.qrSecret);
  assert.equal(expired.status,410);
  assert.equal((await expired.json()).code,'PAIR_EXPIRED');
  assert.deepEqual(await revoke('id='+next.id),{ok:true,revoked:false,cancelled:false});

  await issue('request-match');
  assert.deepEqual(await revoke('requestId=request-match'),{ok:true,revoked:true,cancelled:false});
  const idFallback=await issue('id-match');
  assert.deepEqual(await revoke('id='+idFallback.id+'&requestId=unmatched'),{ok:true,revoked:true,cancelled:true});
  const valid=await issue('must-survive');
  for (const path of ['pair-code','pair-code?id=','pair-code?id=invalid','pair-code?id=invalid&requestId=must-survive']) {
    assert.equal((await f.desktopApi(path,'DELETE')).status,400);
    assert.equal(f.hub.mobileLink.pairing.id,valid.id);
  }
});

test('conditional renewal replaces the current ID and publishes only the replaced ID',async t=>{
  const f=await fixture(t);
  await f.desktopApi('config','PATCH',{enabled:true});
  const {mobileLink}=f.hub;
  const events=[];
  mobileLink.onChange=event=>events.push({event,currentId:mobileLink.pairing.id});
  const first=await (await f.desktopApi('pair-code','POST')).json();
  for (const previousId of ['not-a-uuid','',null]) {
    assert.equal((await f.desktopApi('pair-code','POST',{previousId})).status,400);
    assert.equal(mobileLink.pairing.id,first.id);
  }
  f.clockAdvance(60000);
  const response=await f.desktopApi('pair-code','POST',{requestId:'renewal',previousId:first.id});
  assert.equal(response.status,201);
  const next=await response.json();
  assert.notEqual(first.id,next.id);
  assert.deepEqual(events,[{event:{pairingReplaced:first.id},currentId:next.id}]);
});

for (const action of ['consumed','revoked','replaced']) {
  for (const when of ['before discovery','during discovery']) {
    test('conditional renewal rejects a code '+action+' '+when,async t=>{
      const f=await fixture(t);
      await f.desktopApi('config','PATCH',{enabled:true});
      const first=await (await f.desktopApi('pair-code','POST')).json();
      const {mobileLink}=f.hub;
      const issue=()=>f.desktopApi('pair-code','POST',{requestId:'stale-renewal',previousId:first.id});
      const originalDiscover=mobileLink.discover;
      const entered=Promise.withResolvers(), discovery=Promise.withResolvers();
      mobileLink.discover=()=>{
        entered.resolve();
        return discovery.promise;
      };
      let renewal, currentId;
      try {
        if (when === 'during discovery') {
          renewal=issue();
          await wait(entered.promise);
        }
        mobileLink.discover=originalDiscover;
        if (action === 'consumed') {
          const paired=await fetch(f.remote+'/api/mobile/pair',{method:'POST',...json({qrSecret:first.qrSecret})});
          assert.equal(paired.status,200);
        } else if (action === 'revoked') {
          assert.equal((await f.desktopApi('pair-code?id='+first.id,'DELETE')).status,200);
        } else {
          const other=await f.desktopApi('pair-code','POST',{requestId:'other-window'});
          assert.equal(other.status,201);
          currentId=(await other.json()).id;
        }
      } finally {
        discovery.resolve();
      }
      if (!renewal) mobileLink.discover=()=>assert.fail('Stale renewal must be rejected before discovery');
      const rejected=await (renewal ?? issue());
      assert.equal(rejected.status,409);
      assert.equal((await rejected.json()).code,'PAIR_SUPERSEDED');
      assert.equal(mobileLink.pairing?.id,currentId);
    });
  }
}

test('a canceled in-flight request cannot sign a pairing before or after discovery',async t=>{
  const f=await fixture(t);
  await f.desktopApi('config','PATCH',{enabled:true});
  const {mobileLink}=f.hub;
  const entered=Promise.withResolvers(), discovery=Promise.withResolvers();
  let discoveries=0;
  mobileLink.discover=()=>{
    discoveries++;
    entered.resolve();
    return discovery.promise;
  };
  const issue=()=>f.desktopApi('pair-code','POST',{requestId:'in-flight'});
  const pending=issue();
  try {
    await wait(entered.promise);
    const revoked=await f.desktopApi('pair-code?requestId=in-flight','DELETE');
    assert.equal(revoked.status,200);
    assert.deepEqual(await revoked.json(),{ok:true,revoked:false,cancelled:true});
  } finally {
    discovery.resolve();
  }
  for (const response of [await pending,await issue()]) {
    assert.equal(response.status,409);
    assert.equal((await response.json()).code,'PAIR_CANCELLED');
  }
  assert.equal(discoveries,1);
  assert.equal(mobileLink.pairing,null);
  for (let i=0;i<70;i++) mobileLink.revokePairing({requestId:'cancel-'+i});
  assert.equal(mobileLink.cancelledPairRequests.size,64);
  f.clockAdvance(120000);
  assert.equal((await issue()).status,201);
  assert.equal(mobileLink.cancelledPairRequests.size,0);
});

for (const eviction of ['capacity','expiry']) {
  test('active cancellation stays in force after tombstone '+eviction,async t=>{
    const f=await fixture(t);
    await f.desktopApi('config','PATCH',{enabled:true});
    const {mobileLink}=f.hub;
    const entered=Promise.withResolvers(), discovery=Promise.withResolvers();
    mobileLink.discover=()=>{
      entered.resolve();
      return discovery.promise;
    };
    const requestId='delayed-window';
    const pending=f.desktopApi('pair-code','POST',{requestId});
    try {
      await wait(entered.promise);
      assert.equal(mobileLink.activePairRequests.get(requestId).cancelled,false);
      const revoked=await f.desktopApi('pair-code?requestId='+requestId,'DELETE');
      assert.equal(revoked.status,200);
      assert.equal((await revoked.json()).cancelled,true);
      if (eviction === 'expiry') f.clockAdvance(120000);
      const count=eviction === 'capacity' ? 64 : 1;
      for (let i=0;i<count;i++) mobileLink.revokePairing({requestId:'other-'+i});
      assert.equal(mobileLink.cancelledPairRequests.has(requestId),false);
      assert.equal(mobileLink.activePairRequests.get(requestId).cancelled,true);
    } finally {
      discovery.resolve();
    }
    const response=await pending;
    assert.equal(response.status,409);
    assert.equal((await response.json()).code,'PAIR_CANCELLED');
    assert.equal(mobileLink.pairing,null);
    assert.equal(mobileLink.activePairRequests.has(requestId),false);
  });
}

test('pairing expires, locks after five failures, and successful credentials persist and revoke across restart',async t=>{
  const f=await fixture(t);
  await f.desktopApi('config','PATCH',{enabled:true});
  const issue=async()=>await (await f.desktopApi('pair-code','POST')).json();
  const pair=data=>fetch(f.remote+'/api/mobile/pair',{method:'POST',...json(data)});
  const first=await issue();
  assert.match(first.code,/^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
  assert.equal(Date.parse(first.expiresAt)-f.hub.mobileLink.now(),60000);
  const link=new URL(first.link);
  assert.equal(link.pathname,'/mobile/pair');
  assert.deepEqual(JSON.parse(Buffer.from(link.hash.slice(3),'base64url')),
    {v:1,id:f.hub.mobileLink.config.computerId,n:f.hub.mobileLink.config.computerName,s:first.qrSecret,u:first.urls});
  f.clockAdvance(60000);
  assert.equal((await pair({qrSecret:first.qrSecret})).status,410);
  const locked=await issue();
  for (let i=0;i<4;i++) assert.equal((await pair({code:'0000-0000'})).status,401);
  const fifth=await pair({code:'0000-0000'});
  assert.equal(fifth.status,410);
  assert.equal((await fifth.json()).code,'PAIR_LOCKED');
  assert.equal((await pair({qrSecret:locked.qrSecret})).status,410);
  for (let round=0;round<2;round++) {
    await issue();
    for (let i=0;i<(round===0?5:2);i++) await pair({code:'00000000'});
  }
  const throttled=await issue();
  assert.equal((await pair({qrSecret:throttled.qrSecret})).status,429);
  f.clockAdvance(60001);
  const valid=await issue();
  f.hub.store.setSetting('window.storage',{'desktop-secret':'desktop-only'});
  const paired=await pair({code:valid.code.toLowerCase().replace('-',''),name:'Mobile test',platform:'Android'});
  assert.equal(paired.status,200);
  assert.match(paired.headers.get('set-cookie'),/^starport_device=.*HttpOnly; SameSite=Lax/);
  const {deviceId,deviceToken,computerId}=await paired.json();
  assert.match(deviceToken,/^sp_dev_[\w-]{43}$/);
  assert.notEqual(f.hub.store.db.prepare('SELECT token_hash FROM mobile_devices WHERE id=?').get(deviceId).token_hash,deviceToken);
  assert.equal((await pair({qrSecret:valid.qrSecret})).status,410);
  await f.restart();
  const headers={'X-Starport-Device':deviceToken};
  for (const [path,credentials] of [['/',headers],['/index.html',{Authorization:'Bearer '+deviceToken}]]) {
    const page=await fetch(f.remote+path,{headers:credentials});
    assert.equal(page.status,200);
    assert.match(page.headers.get('set-cookie'),/^starport_device=.*HttpOnly; SameSite=Lax/);
  }
  const cookie={Cookie:'starport_device='+deviceToken};
  f.hub.registry.configure('codex',{command:join(tmpdir(),'starport-mobile-runtime-fixture-missing.exe'),prefixArgs:[]});
  const runtimePath='/api/providers/codex/runtime';
  assert.equal((await fetch(f.remote+runtimePath)).status,401);
  const providerRuntime=await fetch(f.remote+runtimePath,{headers:cookie});
  assert.equal(providerRuntime.status,200);
  assert.deepEqual(await providerRuntime.json(),{runtimeId:'missing',verification:null});
  const check=await (await fetch(f.remote+'/api/mobile/status-probe',{headers})).json();
  assert.equal(check.computerId,computerId);
  assert.equal(check.deviceId,deviceId);
  assert.equal(check.online,true);
  assert.deepEqual(check.urls,['http://192.168.1.183:'+f.hub.mobileServer.address().port,'http://100.110.12.5:'+f.hub.mobileServer.address().port]);
  assert.equal((await fetch(f.remote+'/api/mobile/session',{method:'POST',headers:{
    Authorization:'Bearer '+deviceToken,Origin:f.remote.replace('http:','https:'),'X-Forwarded-Proto':'https'
  }})).headers.get('set-cookie').endsWith('; Secure'),true);
  const home=await fetch(f.remote,{headers:cookie});
  assert.equal(home.status,200);
  const html=await home.text();
  assert.match(html,/starport-mobile-channel" content="1"/);
  assert.match(html,/rel="manifest" href="\/mobile\/direct.webmanifest"/);
  assert.doesNotMatch(html,new RegExp(f.hub.token+'|hub-storage-seed|HUB_STORAGE'));
  assert.equal((await fetch(f.remote+'/api/window-storage',{method:'PUT',headers:cookie,...json({})})).status,403);
  for (const path of ['/latex/','/world/']) {
    const page=await fetch(f.remote+path,{headers:cookie});
    assert.equal(page.status,200);
    assert.equal((await page.text()).includes(f.hub.token),false);
  }
  const desktopEvents=new AbortController();
  const desktopStream=await fetch(f.desktop+'/api/events',{headers:{'X-Hub-Token':f.hub.token},signal:desktopEvents.signal});
  const events=desktopStream.body.getReader();
  const connectionChanged=async()=>{
    let text='';
    while(!text.includes('"connectionChanged":true'))text+=Buffer.from((await wait(events.read())).value).toString();
    assert.match(text,/event: mobile-devices/);
  };
  try {
    const firstConnection=new AbortController();
    try {
      await fetch(f.remote+'/api/events',{headers,signal:firstConnection.signal});
      await connectionChanged();
      assert.equal((await (await f.desktopApi('config')).json()).devices[0].connected,true);
    } finally {firstConnection.abort();}
    await connectionChanged();
    f.clockAdvance(91000);
    assert.equal((await (await f.desktopApi('config')).json()).devices[0].online,false);
  } finally {desktopEvents.abort();}
  const controller=new AbortController();
  t.after(()=>controller.abort());
  const sse=await fetch(f.remote+'/api/events',{headers,signal:controller.signal});
  const reader=sse.body.getReader();
  assert.match(Buffer.from((await reader.read()).value).toString(),/connected/);
  assert.equal((await f.desktopApi('devices/'+deviceId,'DELETE')).status,200);
  const notice = await wait(reader.read());
  assert.match(Buffer.from(notice.value).toString(),/DEVICE_REVOKED/);
  assert.equal((await wait(reader.read())).done,true);
  const revoked=await fetch(f.remote+'/api/mobile/status-probe',{headers});
  assert.equal(revoked.status,401);
  assert.equal((await revoked.json()).code,'DEVICE_REVOKED');
  const alias=await issue();
  const throughAlias=await pair({secret:alias.qrSecret,deviceName:'Native WebView',platform:'Android'});
  assert.equal(throughAlias.status,200);
  assert.equal((await (await f.desktopApi('config')).json()).devices[0].name,'Native WebView');
});

test('mobile setup routes only run on the desktop and serve the portable APK or debug fallback',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'starport-mobile-apk-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const primary=join(dir,'StarPort-Mobile.apk'),fallback=join(dir,'app-debug.apk'),reveals=[],opened=[],firewallCommands=[];
  let allowed=false;
  const f=await fixture(t,{openUrl:async url=>opened.push(url),fileActions:{perform:async(...args)=>{reveals.push(args);return {ok:true};}},
    mobileOptions:{apkPaths:[primary,fallback],tailscaleOptions:{platform:'darwin'},probe:async()=>({installed:false,state:'not_installed'}),
      firewallOptions:{platform:'win32',command:async (file,args)=>{
        firewallCommands.push([file,args]);
        if(file==='netsh.exe')return {ok:allowed,error:{code:1}};
        if(args.at(-1).includes('Start-Process')) { allowed=true;return {ok:true}; }
        return {ok:allowed,stdout:allowed?'allowed\r\n':''};
      }}}});
  assert.equal((await f.desktopApi('apk')).status,404);
  const key='STARPORT_APK_RELEASE_URL',previous=process.env[key];
  t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous;});
  const release='https://github.com/dacapo468/StarPort/releases/';
  delete process.env[key];
  const missing=(await (await f.desktopApi('config')).json()).apk;
  assert.equal(missing.available,false);
  assert.equal(missing.releaseUrl,release+'latest');
  process.env[key]=release+'tag/v1.0';
  assert.equal((await f.hub.mobileLink.apk()).releaseUrl,release+'tag/v1.0');
  process.env[key]='https://github.com/example-owner/nonpublic-repo/releases/latest';
  assert.equal((await f.hub.mobileLink.apk()).releaseUrl,release+'latest');
  assert.equal((await f.desktopApi('apk/reveal','POST')).status,404);
  assert.equal((await f.desktopApi('firewall','POST')).status,409);
  await writeFile(fallback,'debug');
  assert.equal(await (await f.desktopApi('apk')).text(),'debug');
  await writeFile(primary,'portable');
  const apk=await f.desktopApi('apk');
  assert.equal(apk.headers.get('content-type'),'application/vnd.android.package-archive');
  assert.equal(apk.headers.get('content-disposition'),'attachment; filename="StarPort-Mobile.apk"');
  assert.equal(apk.headers.get('cache-control'),'no-store');
  assert.equal(await apk.text(),'portable');
  const config=await (await f.desktopApi('config','PATCH',{enabled:true})).json();
  assert.equal(config.apk.path,primary);
  assert.equal(config.apk.sizeBytes,8);
  assert.ok(Number.isFinite(Date.parse(config.apk.updatedAt)));
  assert.equal(config.firewall.checked,true);
  assert.equal(config.firewall.allowed,false);
  assert.match(config.tailscale.mobileQrSvg,/^<svg/);

  const pair=await (await f.desktopApi('pair-code','POST')).json();
  const device=await (await fetch(f.remote+'/api/mobile/pair',{method:'POST',...json({qrSecret:pair.qrSecret})})).json();
  assert.ok(device.deviceToken);
  for(const [path,method] of [['apk','GET'],['tailscale/setup','POST'],['tailscale/open-download','POST'],['firewall','POST']]){
    const response=await fetch(f.remote+'/api/mobile/'+path,{method,headers:{'X-Starport-Device':device.deviceToken}});
    assert.equal(response.status,403,path);
    assert.deepEqual(await response.json(),{error:'此操作仅限电脑端'});
  }
  assert.deepEqual(reveals,[]);
  assert.deepEqual(opened,[]);
  assert.equal((await f.desktopApi('apk/reveal','POST')).status,404);
  assert.deepEqual(reveals,[]);
  assert.equal((await f.desktopApi('tailscale/setup','POST',{action:'invalid'})).status,400);
  const setup=await (await f.desktopApi('tailscale/setup','POST')).json();
  assert.equal(setup.fallbackOpened,true);
  assert.equal((await f.desktopApi('tailscale/open-download','POST',{mobile:true})).status,200);
  assert.deepEqual(opened,['https://tailscale.com/download','https://tailscale.com/download']);
  const changed=await (await f.desktopApi('firewall','POST')).json();
  assert.deepEqual(changed,{platform:'win32',supported:true,checked:true,allowed:true,port:config.port});
  const elevation=firewallCommands.find(([,args])=>args.at(-1).includes('Start-Process'))[1].at(-1);
  assert.match(elevation,/-Verb RunAs .*?-Wait/);
  const command=Buffer.from(elevation.match(/-EncodedCommand (\S+)'/)[1],'base64').toString('utf16le');
  assert.match(command,/delete rule name="StarPort Mobile Direct"/);
  assert.ok(command.includes(`localport=${config.port} remoteip=localsubnet,100.64.0.0/10 profile=any`));
});

const tailExe='C:\\Program Files\\Tailscale\\tailscale.exe';
const tailGui='C:\\Program Files\\Tailscale\\tailscale-ipn.exe';
const authUrl='https://login.tailscale.com/a/test';

test('Tailscale probe detects standard paths and classifies daemon status independently of PATH',async()=>{
  const env={ProgramFiles:'C:\\Program Files'};
  const missing=await probeTailscale({platform:'win32',env,exists:()=>false,command:async()=>({ok:false})});
  assert.deepEqual([missing.installed,missing.state,missing.canAutoInstall],[false,'not_installed',false]);
  for(const [backend,state] of [['Stopped','stopped'],['NeedsLogin','needs_login'],['Starting','starting'],['Running','running']]){
    const options={platform:'win32',env,exists:file=>[tailExe,tailGui].includes(file),command:async(file,args)=>{
      assert.equal(file,tailExe);assert.deepEqual(args,['status','--json']);
      return {ok:backend==='Running',stdout:JSON.stringify({BackendState:backend,AuthURL:authUrl,TailscaleIPs:['100.65.1.2'],Self:{HostName:'host',DNSName:'host.network.ts.net.'}})};
    }};
    const result=await probeTailscale(options);
    assert.equal(result.state,state);
    assert.equal(result.cliPath,tailExe);
    assert.equal(result.guiPath,tailGui);
    assert.equal(result.authUrl,authUrl);
    assert.equal(result.hostName,'host');
    assert.equal(result.tailscaleIp,backend==='Running'?'100.65.1.2':null);
    assert.equal(result.magicDns,backend==='Running'?'host.network.ts.net':null);
  }
  const path='/Applications/Tailscale.app/Contents/MacOS/Tailscale';
  const mac=await probeTailscale({platform:'darwin',exists:file=>file===path,command:async()=>({ok:false,stderr:'cannot connect to daemon'})});
  assert.equal(mac.cliPath,path);assert.equal(mac.state,'stopped');
});

test('single-flight winget setup launches the GUI, opens login, refreshes state and falls back on failure',async t=>{
  let state='absent',releaseInstall,beginInstall,failed=false;
  const installing=new Promise(resolve=>{beginInstall=resolve;});
  const opened=[],commands=[];
  const options={platform:'win32',env:{ProgramFiles:'C:\\Program Files'},exists:file=>state!=='absent'&&[tailExe,tailGui].includes(file),
    sleep:async()=>{},spawnProcess:(file,args,opts)=>{
      assert.equal(file,tailGui);assert.deepEqual(args,[]);assert.equal(opts.detached,true);
      const child=new EventEmitter();child.unref=()=>commands.push('unref');
      queueMicrotask(()=>{state='NeedsLogin';child.emit('spawn');});return child;
    },command:async(file,args)=>{
      if(file==='where.exe')return {ok:args[0]==='winget.exe',stdout:'winget.exe\r\n'};
      if(file==='winget.exe'){
        commands.push(args);
        if(failed)return {ok:false};
        await new Promise(resolve=>{releaseInstall=resolve;beginInstall();});
        state='Stopped'; return {ok:true};
      }
      return {ok:true,stdout:JSON.stringify({BackendState:state,AuthURL:state==='NeedsLogin'?authUrl:null,TailscaleIPs:['100.100.2.3']})};
    }};
  const f=await fixture(t,{openUrl:async url=>opened.push(url),mobileOptions:{probe:undefined,tailscaleOptions:options,scan:()=>({lan:scan().lan})}});
  const request=f.desktopApi('tailscale/setup','POST',{action:'auto'});
  await wait(installing);
  const single=f.hub.mobileLink.tailSetup;
  assert.equal(f.hub.mobileLink.setupTailscale('install'),single);
  const busy=await (await f.desktopApi('config?refresh=1')).json();
  assert.equal(busy.tailscale.phase,'installing');assert.equal(busy.tailscale.busy,true);
  releaseInstall();
  const pending=await (await request).json();
  assert.equal(pending.tailscale.state,'needs_login');assert.equal(pending.tailscale.phase,'waiting-login');
  assert.deepEqual(commands,[['install','--id','Tailscale.Tailscale','--exact','--accept-package-agreements','--accept-source-agreements'],'unref']);
  assert.deepEqual(opened,[authUrl]);
  state='Running';
  assert.equal((await (await f.desktopApi('config')).json()).tailscale.state,'needs_login');
  const online=(await (await f.desktopApi('config?refresh=1')).json()).tailscale;
  assert.equal(online.state,'running');assert.equal(online.ip,'100.100.2.3');
  state='absent';failed=true;
  const fallback=await (await f.desktopApi('tailscale/setup','POST',{action:'install'})).json();
  assert.equal(fallback.fallbackOpened,true);
  assert.equal(opened.at(-1),'https://tailscale.com/download/windows');
});

test('CLI login captures a split auth URL and closes its child, including on timeout',async()=>{
  for(const silent of [false,true]){
    let child,closed=false;
    const opened=[];
    const service=createMobileTailscale({platform:'linux',loginTimeout:silent?80:2000,
      openUrl:async url=>opened.push(url),spawnProcess:(file,args,opts)=>{
        assert.deepEqual(args,['login']);
        const script=silent?'setInterval(()=>{},1000)':
          'process.stdout.write("https://login.tailscale.com/"); setTimeout(()=>process.stdout.write("a/test\\n"),20); setInterval(()=>{},1000)';
        child=spawn(process.execPath,['-e',script],opts);
        child.on('close',()=>{closed=true;});
        return child;
      }});
    const result=await service.setup({action:'login',refresh:async()=>({installed:true,state:'needs_login',cliPath:'tailscale'}),report:()=>{}});
    assert.equal(closed,true);
    assert.ok(child.exitCode!==null||child.signalCode!==null);
    assert.deepEqual(opened,silent?[]:[authUrl]);
    assert.equal(result.phase,'waiting-login');
  }
});

test('window-profile skips desktop storage and external link handlers on mobile',async()=>{
  const js=await readFile(new URL('../public/window-profile.js',import.meta.url),'utf8');
  runInNewContext(js,{
    document:{querySelector:selector=>{assert.match(selector,/starport-mobile-channel/);return {content:'1'};}},
    window:{addEventListener(){assert.fail('mobile must not install desktop handlers');}},
    fetch(){assert.fail('mobile must not call desktop routes');}
  });
});

const funnelHost='host.network.ts.net';
function funnelConfig(entries) {
  return {
    AllowFunnel:Object.fromEntries(entries.filter(([, ,publicRoute=true])=>publicRoute).map(([port])=>[funnelHost+':'+port,true])),
    Web:Object.fromEntries(entries.map(([port,Proxy])=>[funnelHost+':'+port,{Handlers:{'/':{Proxy}}}]))
  };
}

test('Funnel probe detects only the mobile mapping, and reserves private and public mappings',async()=>{
  let result={ok:true,stdout:'{}'};
  const tailscale=createMobileTailscale({platform:'win32',exists:()=>true,command:async(_file,args,opts)=>{
    if (args[0]==='status') return {ok:true,stdout:'{"BackendState":"Running"}'};
    assert.deepEqual(args,['funnel','status','--json']);
    assert.equal(opts.timeout,2000);
    return result;
  }});
  assert.equal((await tailscale.probe()).funnel,undefined);
  assert.equal((await tailscale.probe({port:'3211'})).funnel,undefined);
  assert.equal((await tailscale.probe({port:3211})).funnel.state,'off');
  const target='http://localhost:3211/';
  result={ok:true,stdout:JSON.stringify(funnelConfig([[443,'http://localhost:7777'],[8443,target],[10000,'http://localhost:9999',false]]))};
  assert.deepEqual((await tailscale.probe({port:3211})).funnel,{
    state:'active',active:true,url:'https://'+funnelHost+':8443',httpsPort:8443,target,occupiedPorts:[443,10000],needsElevation:false
  });
  result={ok:false,stderr:'Access is denied'};
  const denied=(await tailscale.probe({port:3211})).funnel;
  assert.deepEqual([denied.state,denied.active,denied.needsElevation],['access_denied',false,true]);
});

test('Funnel enables mobile, returns before approval, updates SSE and QR, and removes only its own mapping',async t=>{
  let child, target;
  const calls=[], opened=[];
  const authorization='https://login.tailscale.com/f/funnel?node=test';
  const f=await fixture(t,{openUrl:async url=>opened.push(url),mobileOptions:{probe:undefined,tailscaleOptions:{
    platform:'win32',exists:()=>true,
    command:async(_file,args)=>{
      calls.push(args);
      if (args[0]==='status') return {ok:true,stdout:'{"BackendState":"Running"}'};
      if (args[1]==='status') return {ok:true,stdout:JSON.stringify(funnelConfig([
        [443,'http://127.0.0.1:7777'],...(target?[[8443,target]]:[])
      ]))};
      assert.deepEqual(args,['funnel','--https=8443','off']);
      target=null;
      return {ok:true};
    },
    spawnProcess:(_file,args)=>{
      calls.push(args);
      assert.deepEqual(args,['funnel','--bg','--https=8443',f.remote]);
      child=new EventEmitter();
      child.stdout=new EventEmitter();
      child.stderr=new EventEmitter();
      child.kill=()=>queueMicrotask(()=>child.emit('close',null));
      queueMicrotask(()=>{
        child.stderr.emit('data','https://login.tailscale.com.evil.example/f/funnel\nhttps://login.tailscale.com/f/fun');
        child.stderr.emit('data','nel?node=test\r\n');
      });
      return child;
    }
  }}});
  const broadcast=Promise.withResolvers();
  const original=f.hub.mobileLink.onChange;
  f.hub.mobileLink.onChange=data=>{
    original(data);
    if (f.hub.mobileLink.funnelProgress.phase==='active') broadcast.resolve(data);
  };
  assert.equal((await f.desktopApi('tailscale/funnel','POST',{enabled:1})).status,400);
  assert.equal((await f.desktopApi('tailscale/open-funnel-auth','POST')).status,409);
  const pending=await wait(f.desktopApi('tailscale/funnel','POST',{enabled:true}).then(r=>r.json()));
  assert.equal(pending.running,true);
  assert.equal(pending.funnel.phase,'waiting-funnel-auth');
  assert.equal(pending.funnel.authUrl,authorization);
  assert.equal(pending.funnel.busy,true);
  assert.deepEqual(opened,[authorization]);
  assert.equal((await f.desktopApi('tailscale/open-funnel-auth','POST')).status,200);
  assert.deepEqual(opened,[authorization,authorization]);
  await f.desktopApi('config','PATCH',{publicUrl:'https://other.example'});
  const before=await (await f.desktopApi('pair-code','POST')).json();
  target=f.remote;
  child.emit('close',0);
  assert.deepEqual(await wait(broadcast.promise),{pairingChanged:true});
  assert.equal(f.hub.mobileLink.pairing,null);
  const config=await (await f.desktopApi('config')).json();
  const host=funnelHost+':8443', origin='https://'+host;
  assert.equal(config.funnel.url,origin);
  assert.equal(config.funnel.phase,'active');
  assert.deepEqual(config.urls,[before.urls[0],origin,...before.urls.slice(1)]);
  const code=await (await f.desktopApi('pair-code','POST')).json();
  assert.ok(code.link.startsWith(origin+'/mobile/pair#d='));
  const payload=JSON.parse(Buffer.from(code.link.split('#d=')[1],'base64url'));
  assert.deepEqual(payload.u,config.urls);
  function remote(path,method,requestOrigin,data,token) {
    return new Promise((resolve,reject)=>{
      const req=request(f.remote+'/api/mobile/'+path,{method,headers:{Host:host,Origin:requestOrigin,
        ...(token?{'X-Starport-Device':token}:{})}},res=>{
        let raw='';
        res.setEncoding('utf8').on('data',chunk=>{raw+=chunk;}).on('end',()=>{
          resolve({status:res.statusCode,headers:res.headers,data:JSON.parse(raw)});
        });
      });
      req.on('error',reject);
      req.end(data?JSON.stringify(data):undefined);
    });
  }
  assert.equal((await remote('ping','GET','http://'+host)).status,403);
  const paired=await remote('pair','POST',origin,{code:code.code});
  assert.equal(paired.status,200);
  assert.match(paired.headers['set-cookie'][0],/; Secure$/);
  for (const path of ['tailscale/funnel','tailscale/open-funnel-auth']) {
    const result=await remote(path,'POST',origin,{enabled:false},paired.data.deviceToken);
    assert.equal(result.status,403);
    assert.equal(result.data.error,'此操作仅限电脑端');
  }
  const off=await (await f.desktopApi('tailscale/funnel','POST',{enabled:false})).json();
  assert.equal(off.funnel.active,false);
  assert.equal(off.funnel.phase,'off');
  assert.deepEqual(off.funnel.occupiedPorts,[443]);
  assert.deepEqual(calls.filter(args=>args[0]==='funnel'&&args[1]!=='status'),[
    ['funnel','--bg','--https=8443',f.remote],['funnel','--https=8443','off']
  ]);
});

test('Windows Funnel helper reads occupied ports and records the resulting mapping under UAC', {skip:process.platform!=='win32'},async t=>{
  const directory=await mkdtemp(join(tmpdir(),'starport-funnel-fixture-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const cli=join(directory,'mock-tailscale.cmd'), script=join(directory,'cli.cjs'), state=join(directory,'state');
  const occupied=JSON.stringify(funnelConfig([[443,'http://127.0.0.1:7777',false]]));
  const active=JSON.stringify(funnelConfig([[443,'http://127.0.0.1:7777',false],[8443,'http://127.0.0.1:3211']]));
  await writeFile(cli,'@echo off\r\n"'+process.execPath+'" "'+script+'" %*\r\nexit /b %ERRORLEVEL%\r\n');
  await writeFile(script,`
    const {existsSync,writeFileSync,rmSync}=require('node:fs');
    const args=process.argv.slice(2).join(' ');
    const state=${JSON.stringify(state)};
    switch(args) {
      case 'funnel status --json': console.log(existsSync(state)?${JSON.stringify(active)}:${JSON.stringify(occupied)}); break;
      case 'funnel --bg --https=8443 http://127.0.0.1:3211': writeFileSync(state,'active'); break;
      case 'funnel --https=8443 off': rmSync(state); break;
      default: console.error('Unexpected command',args); process.exit(1);
    }
  `);
  let saved, helperResult, uac=0;
  const service=createMobileTailscale({platform:'win32',exists:file=>file===tailExe,
    readFunnel:()=>saved,saveFunnel:(_port,funnel)=>{saved=funnel;},
    spawnProcess:()=>assert.fail('unelevated CLI should not write when status is denied'),
    command:async(file,args)=>{
      if (file===tailExe) return {ok:false,stderr:'Access is denied'};
      assert.equal(file,'powershell.exe');
      assert.match(args.at(-1),/-Verb RunAs/);
      const original=Buffer.from(args.at(-1).match(/-EncodedCommand (\S+)'/)[1],'base64').toString('utf16le');
      const script=original.replaceAll("'"+tailExe+"'","'"+cli.replaceAll("'","''")+"'");
      const encoded=Buffer.from(script,'utf16le').toString('base64');
      uac++;
      // Execute the exact helper with a fake CLI under normal permissions, without opening UAC.
      helperResult=await mobileCommand(file,['-NoProfile','-NonInteractive','-EncodedCommand',encoded],{timeout:12000});
      return helperResult;
    }});
  const refresh=()=>service.probe({port:3211});
  const options={port:3211,refresh,report:()=>{}};
  assert.equal((await refresh()).funnel.state,'access_denied');
  const enabled=await service.enableFunnel(options);
  assert.equal(enabled.phase,'active',JSON.stringify({enabled,helperResult}));
  assert.equal((await refresh()).funnel.url,'https://'+funnelHost+':8443');
  assert.deepEqual(saved.occupiedPorts,[443]);
  assert.equal((await service.disableFunnel(options)).phase,'off');
  assert.equal(saved.active,false);
  assert.equal(uac,2);
});

test('paired phones can read and edit user profiles and avatars until the device is revoked', async t => {
  const f = await fixture(t);
  await f.desktopApi('config', 'PATCH', { enabled:true });
  const { qrSecret } = await (await f.desktopApi('pair-code', 'POST')).json();
  const paired = await fetch(f.remote+'/api/mobile/pair',{method:'POST',...json({qrSecret})});
  assert.equal(paired.status, 200);
  const { deviceToken, deviceId } = await paired.json();
  const request = (suffix='', method='GET', data) => fetch(f.remote+'/api/user-profile'+suffix, {
    method, headers:{ 'X-Starport-Device':deviceToken, 'Content-Type':'application/json' },
    ...(data===undefined ? {} : json(data))
  });
  const dataBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAEUlEQVR4nGP8zwACTGASRgEAFEABBVDVLjgAAAAASUVORK5CYII=';
  const current = await request();
  assert.equal(current.status, 200);
  const { revision } = await current.json();
  const rename = await request('', 'PATCH', { name:'Phone user', revision });
  assert.equal(rename.status, 200);
  const upload = await request('/avatar','POST',{revision:(await rename.json()).revision,dataBase64});
  assert.equal(upload.status, 200);
  const profile = await upload.json();
  const image = await request('/avatar');
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('x-content-type-options'),'nosniff');
  assert.equal(Buffer.from(await image.arrayBuffer()).toString('base64'),dataBase64);
  const reset = await request('/avatar','DELETE',{revision:profile.revision});
  assert.equal(reset.status, 200);
  assert.equal((await reset.json()).avatarUrl,'');
  assert.equal((await f.desktopApi('devices/'+deviceId,'DELETE')).status,200);
  for (const [path, method, data] of [
    ['', 'GET'], ['/avatar','GET'], ['', 'PATCH',{name:'Revoked',revision:profile.revision+1}],
    ['/avatar','POST',{revision:profile.revision+1,dataBase64}], ['/avatar','DELETE',{revision:profile.revision+1}]
  ]) {
    const denied = await request(path, method, data);
    assert.equal(denied.status,401);
    assert.equal((await denied.json()).code,'DEVICE_REVOKED');
  }
});
