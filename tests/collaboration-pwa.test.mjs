import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { createCollaborationHub,collaborationUrl } from '../src/collaboration/server.mjs';
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('install assets have real matching icons and the group server exposes only its public shell',async t=>{
  const manifest=JSON.parse(await readFile('public/mobile/manifest.webmanifest','utf8'));assert.equal(manifest.display,'standalone');assert.equal(manifest.start_url,'/');
  const direct=JSON.parse(await readFile('public/mobile/direct.webmanifest','utf8'));
  assert.deepEqual(direct.icons,manifest.icons);
  assert.deepEqual(manifest.icons.map(icon=>[icon.sizes,icon.purpose]),[
    ['192x192','any'],['512x512','any'],['512x512','maskable'],
  ]);
  for(const icon of manifest.icons){
    const size=Number(icon.sizes.split('x')[0]),bytes=await readFile('public'+icon.src);
    assert.equal(bytes.readUInt32BE(16),size);
    assert.equal(bytes.readUInt32BE(20),size);
    if(icon.purpose==='maskable')assert.equal(bytes[25],2); // RGB PNG, with no alpha channel.
  }
  const hub=createCollaborationHub({port:0,dataDir:await mkdtemp(join(tmpdir(),'starport-pwa-'))});await hub.listen();t.after(()=>hub.close());
  for(const path of ['/','/sw.js','/manifest.webmanifest','/mobile/app.js','/mobile/invitation.js','/mobile/composer.js','/vendor/marked.min.js','/vendor/purify.min.js',...manifest.icons.map(icon=>icon.src)]){const response=await fetch(hub.origin()+path);assert.equal(response.status,200);assert.match(response.headers.get('content-security-policy'),/frame-ancestors 'none'/);}
  const english=await fetch(hub.origin()+'/manifest.en.webmanifest');
  assert.equal(english.status,200);
  const localized=await english.json();
  assert.equal(localized.lang,'en');
  assert.deepEqual(localized.icons,manifest.icons);
  assert.equal(localized.id,manifest.id);
  assert.equal(localized.start_url,manifest.start_url);
  for(const path of ['/.data/hub.sqlite','/src/server.mjs','/api/state'])assert.ok((await fetch(hub.origin()+path)).status>=400);
  assert.throws(()=>collaborationUrl('http://192.168.1.2:3218'),/HTTPS/);assert.throws(()=>createCollaborationHub({host:'0.0.0.0'}),/HTTPS/);
});

test('service worker caches only the shell, excludes account APIs and mutations, and serves offline shell',async()=>{
  const listeners={},saved=new Map(),waits=[];let offline=false,claimed=false;
  const origin='https://groups.example';
  const url=request=>new URL(typeof request==='string'?request:request.url,origin);
  const key=request=>url(request).pathname+url(request).search;
  const versioned='/mobile/app.js?v=0123456789abcdef';
  const maskable='/mobile/icon-maskable-512.png';
  const html='<script src="'+versioned+'"></script>';
  const cache={match:async request=>saved.get(key(request))?.clone(),
    put:async(request,response)=>saved.set(key(request),response),
    keys:async()=>[...saved.keys()].map(path=>new Request(origin+path)),
    delete:async request=>saved.delete(key(request))};
  const removed=[];
  const caches={open:async()=>cache,keys:async()=>['starport-mobile-shell-v1','unrelated'],
    delete:async name=>removed.push(name)};
  const self={location:{origin},addEventListener:(name,handler)=>listeners[name]=handler,skipWaiting(){},clients:{claim:async()=>claimed=true}};
  const fetch=async request=>{
    if(offline)throw Error('offline');
    return new Response(key(request)==='/'?html:'network '+key(request),
      {headers:{'Cache-Control':'public, max-age=31536000, immutable'}});
  };
  runInNewContext(await readFile('public/mobile/sw.js','utf8'),{self,caches,fetch,URL,Response});
  const install=[];listeners.install({waitUntil:p=>install.push(p)});await Promise.all(install);assert.ok(saved.has('/'));assert.ok([...saved.keys()].every(path=>!path.startsWith('/api/')));
  assert.ok(saved.has(versioned));
  assert.ok(saved.has('/manifest.en.webmanifest'));
  assert.ok(saved.has(maskable));
  assert.equal(saved.has('/mobile/app.js'),false);
  const activation=[];listeners.activate({waitUntil:p=>activation.push(p)});await Promise.all(activation);assert.equal(claimed,true);
  assert.deepEqual(removed,['starport-mobile-shell-v1']);
  const dispatch=async(path,method='GET')=>{let promise;listeners.fetch({request:new Request('https://groups.example'+path,{method}),waitUntil:p=>waits.push(p),respondWith:p=>promise=p});const response=promise&&await promise;await Promise.all(waits.splice(0));return response;};
  for(const path of ['/api/auth/session','/api/state','/api/rooms/room/messages','/mobile/app.js?account=secret','/private'])assert.equal(await dispatch(path),undefined);
  assert.equal(await dispatch('/','POST'),undefined);
  assert.equal(await (await dispatch(versioned)).text(),'network '+versioned);
  offline=true;
  assert.equal(await (await dispatch('/')).text(),html);
  assert.equal(await (await dispatch(versioned)).text(),'network '+versioned);
  assert.equal(await (await dispatch(maskable)).text(),'network '+maskable);
  assert.ok([...saved.keys()].every(path=>!path.startsWith('/api/')));
});
