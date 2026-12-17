import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub } from '../src/server.mjs';

test('public sends reject removed desk models, empty desks and unmatched companion tuning before launch', async t=>{
  const dataDir=mkdtempSync(join(tmpdir(),'starport-desk-empty-'));
  const launchedModels=[];
  let probes=0;
  const registry={resolve:()=>({command:process.execPath,prefixArgs:[]}),
    probe:async()=>{probes++;return {loggedIn:true};},list:async()=>[],record(){}};
  const hub=createHub({dataDir,port:0,mobilePort:0,registry,implementations:{codex:async({emit,options})=>{
    launchedModels.push(options.model);emit({type:'replace',text:'previous answer'});
  }}});
  t.after(async()=>{await hub.close();rmSync(dataDir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+await hub.listen()+'/api';
  const {workflows,store}=hub;
  const companion=workflows.createCompanion({name:'Pilot',provider:'codex',model:'desk-model'});
  const chat=store.newChat({provider:'codex',workspace:dataDir,options:{codex:{model:'unmatched'}}});
  const {desk}=workflows.companionDesk(companion,chat);
  const send=(id,body)=>fetch(base+'/chats/'+id+'/messages',{method:'POST',
    headers:{'Content-Type':'application/json','X-Hub-Token':hub.token},body:JSON.stringify({text:'hello',...body})});
  assert.equal((await send(desk.id,{})).status,202);
  await hub.runner.active.get(desk.id)?.done;
  const before=store.messages(desk.id), beforeProbes=probes;
  assert.deepEqual(launchedModels,['desk-model']);
  let response=await send(chat.id,{companionId:companion.id});
  assert.equal(response.status,409);
  assert.match((await response.json()).error,/重新选择模型/);
  assert.deepEqual(store.messages(chat.id),[]);
  workflows.updateCompanion(companion.id,{gears:[{id:'new',name:'新档',provider:'codex',model:'replacement'}]});
  for(const body of [{},{companionId:companion.id}]){
    response=await send(desk.id,body);
    assert.equal(response.status,409);
    assert.match((await response.json()).error,/重新选择模型/);
  }
  workflows.updateCompanion(companion.id,{gears:[]});
  for(const body of [{},{companionId:null},{companionId:'other',desk:true}]){
    response=await send(desk.id,body);
    assert.equal(response.status,409);
    assert.match((await response.json()).error,/请选择模型/);
  }
  assert.deepEqual(launchedModels,['desk-model']);
  assert.equal(probes,beforeProbes);
  assert.deepEqual(store.messages(desk.id),before);
  assert.equal(Object.keys(workflows.lastDirectGearIds()).length,0);
  const internal=await hub.runner.start(desk.id,'accepted internal turn',[],{desk:true});
  await internal.done;
  assert.deepEqual(launchedModels,['desk-model','desk-model']);
});

test('isolated HTTP service preserves empty presets and room memories across restarts', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-gear-api-'));
  let hub, base;
  let connected = false;
  const registry = { list: async () => [{id:'codex', installed:true, status:'installed', loggedIn:connected?true:undefined}] };
  async function start() {
    hub = createHub({ dataDir, port:0, mobilePort:0, registry });
    base = 'http://127.0.0.1:' + await hub.listen();
  }
  async function call(method, path, body) {
    const response = await fetch(base+'/api/'+path, { method,
      headers:{'X-Hub-Token':hub.token,'Content-Type':'application/json'},
      body:body===undefined?undefined:JSON.stringify(body) });
    return {status:response.status,data:await response.json()};
  }
  t.after(async()=>{await hub?.close();rmSync(dataDir,{recursive:true,force:true});});
  await start();
  const { WorldRealm } = await import('../src/plugins/world.mjs');
  const realm = new WorldRealm(hub.store,{rootDir:join(dataDir,'world')});
  realm.ensureDefaultCompanions({force:true,avatars:[],portraits:[]});
  realm.close();
  await call('GET','state');
  const id = 'default_chatgpt';
  const lookup = async () => (await call('GET','workflows/state')).data.companions.find(p=>p.id===id);
  assert.deepEqual((await lookup()).gears,[]);
  connected = true;
  await call('GET','state');
  assert.deepEqual((await lookup()).gears,[]);
  const {status,data:initial}=await call('PATCH','companions/'+id,{expectedGears:[],
    gears:[{id:'selected',name:'已选档',provider:'codex',model:'fixture'}]});
  assert.equal(status,200);
  assert.equal(initial.gears.length,1);
  assert.equal((await call('PATCH','companions/'+id,{gears:[],expectedGears:initial.gears})).status,200);
  connected = false;
  await call('GET','state');
  connected = true;
  await call('GET','state');
  assert.deepEqual((await lookup()).gears,[]);
  const initialSix=Array.from({length:6},(_,index)=>({id:'slot'+index,name:'档'+index,provider:'codex',model:'fixture',effort:''}));
  const partner=(await call('POST','companions',{name:'同参数档位',provider:'codex',gearVersion:2,gears:initialSix})).data;
  const additions=await Promise.all(['left','right'].map(name=>call('PATCH','companions/'+partner.id,
    {expectedGears:initialSix,gears:[...initialSix,{...initialSix[0],id:name,name}]})));
  assert.deepEqual(additions.map(r=>r.status).sort(),[200,409]);
  const room=hub.store.group('隔离项目');
  hub.workflows.rememberDirectGear(room.id,partner.id,'slot1');
  hub.workflows.rememberDirectGear(null,partner.id,'slot2');
  await hub.close();hub=null;
  await start();
  await call('GET','state');
  assert.deepEqual((await lookup()).gears,[]);
  const {data}=await call('GET','workflows/state');
  assert.equal(data.lastDirectGearIds[room.id][partner.id],'slot1');
  assert.equal(data.lastDirectGearIds.default[partner.id],'slot2');
});
