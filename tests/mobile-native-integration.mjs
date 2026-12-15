import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createHub } from '../src/server.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const tools = resolve(root,'..','tools');
const javaBin = join(process.env.JAVA_HOME || join(tools,'jdk17'),'bin');
const androidJar = join(process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || join(tools,'android-sdk'),'platforms/android-36/android.jar');
const androidSources = join(root,'apps/mobile/android/app/src/main/java/app/starport/mobile');
const cache = process.env.GRADLE_USER_HOME || join(tools,'gradle-cache');

test('Android Java client pairs, persists newly announced routes, and observes revocation on an isolated hub', async () => {
  const jsonDir = join(cache,'caches/modules-2/files-2.1/org.json/json/20240303');
  const jsonJars = (await readdir(jsonDir,{recursive:true})).filter(path => path.endsWith('json-20240303.jar'));
  assert.ok(jsonJars.length, 'Run the Android unit-test build first to cache org.json');
  const jsonJar = join(jsonDir,jsonJars[0]);
  const dataDir = await mkdtemp(join(tmpdir(),'starport-mobile-native-'));
  const desktopHost = '127.0.0.1';
  let tailscaleIp=null;
  const scan = () => ({lan:[{ name:'Loopback', ip:desktopHost }],tailscaleIp,magicDns:null});
  let hub, java;
  try {
    execFileSync(join(javaBin,'javac'), ['-encoding','UTF-8','-cp',[jsonJar,androidJar].join(delimiter),'-d',dataDir,
      ...['UrlPolicy','PairingLink','EndpointProber','ComputerStore'].map(name => join(androidSources,name+'.java')),
      join(root,'tests/fixtures/MobileNativeIntegration.java')], {stdio:'inherit',windowsHide:true,timeout:20000});
    hub = createHub({dataDir,port:0,mobilePort:0,mobileOptions:{scan,probe:async () => ({})}});
    const desktop = 'http://'+desktopHost+':'+await hub.listen();
    const admin = (route,method,body) => fetch(desktop+'/api/mobile/'+route,{
      method,headers:{'X-Hub-Token':hub.token,'Content-Type':'application/json'},
      body:body && JSON.stringify(body)
    });
    assert.equal((await admin('config','PATCH',{enabled:true,computerName:'Isolated Starport'})).status,200);
    const issued = await admin('pair-code','POST');
    assert.equal(issued.status,201);
    const {link} = await issued.json();

    java = spawn(join(javaBin,'java'), ['-cp',[dataDir,jsonJar,androidJar].join(delimiter),'app.starport.mobile.MobileNativeIntegration'],
      {stdio:['pipe','pipe','inherit'],windowsHide:true,timeout:20000});
    const completed = once(java,'exit');
    const lines = createInterface({input:java.stdout});
    java.stdin.write(link+'\n');
    try {
      const nextLine=()=>Promise.race([once(lines,'line'),completed.then(() => [])]);
      const [deviceId] = await nextLine();
      assert.match(deviceId ?? '',/^[A-Za-z0-9-]{1,64}$/);
      tailscaleIp='100.101.102.103';
      const tail='http://'+tailscaleIp+':'+hub.mobileServer.address().port;
      const synced=nextLine();
      java.stdin.write(tail+'\n');
      assert.deepEqual(await synced,['synced']);
      assert.equal((await admin('devices/'+deviceId,'DELETE')).status,200);
      java.stdin.end('revoked\n');
      assert.deepEqual(await completed,[0,null]);
    } finally {
      lines.close();
    }
  } finally {
    if (java && java.exitCode===null && java.signalCode===null) {
      const closed = once(java,'close');
      java.kill();
      await closed;
    }
    try { if (hub) await hub.close(); }
    finally { await rm(dataDir,{recursive:true,force:true}); }
  }
});
