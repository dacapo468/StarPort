import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createHub } from '../src/server.mjs';
import { PROVIDERS } from '../src/providers.mjs';
import { BOND_LEVELS } from '../public/world/engine/bond-pack.js';

const edge=process.env.STARPORT_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
async function until(check,label){
  const end=Date.now()+12000;
  do{if(await check())return;await delay(60);}while(Date.now()<end);
  assert.fail(label);
}

async function browser(t,profile){
  const child=spawn(edge,['--headless=new', '--mute-audio','--remote-debugging-port=0','--no-first-run','--disable-background-networking',
    '--disable-gpu','--no-sandbox','--user-data-dir='+profile,'about:blank'],{stdio:'ignore',windowsHide:true});
  const exited=once(child,'exit');
  let socket;
  t.after(async()=>{socket?.close();if(child.exitCode===null)child.kill();await exited;});
  let port;
  await until(async()=>{
    try{port=Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);}catch{}
    return port;
  },'Headless Chromium did not start');
  const pages=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  socket=new WebSocket(pages.find(page=>page.type==='page').webSocketDebuggerUrl);
  await once(socket,'open',{signal:AbortSignal.timeout(8000)});
  const errors=[],pending=new Map(),contexts=new Map();
  let id=0;
  socket.onmessage=event=>{
    const data=JSON.parse(event.data); if(data.method==="Runtime.executionContextCreated" && data.params.context.auxData.isDefault) contexts.set(data.params.context.auxData.frameId,data.params.context.id);
    if(data.method==='Runtime.exceptionThrown')errors.push(data.params.exceptionDetails.text+': '+data.params.exceptionDetails.exception?.description);
    if (data.method === 'Runtime.consoleAPICalled' && data.params.type === 'error') {
      errors.push(data.params.args.map(arg => arg.description ?? arg.value).join(' '));
    }
    pending.get(data.id)?.(data);
  };
  const call=(method,params)=>new Promise((resolve,reject)=>{
    const current=++id;
    const timer=setTimeout(()=>{pending.delete(current);reject(Error('DevTools timeout: '+method));},12000);
    pending.set(current,data=>{
      clearTimeout(timer);pending.delete(current);
      if(data.error)reject(Error(data.error.message));else resolve(data.result);
    });
    socket.send(JSON.stringify({id:current,method,params}));
  });
  const evaluate=async (expression,contextId)=>{
    const data=await call('Runtime.evaluate',{expression,contextId,awaitPromise:true,returnByValue:true})
      .catch(error => { throw new Error('DevTools evaluation failed for ' + expression.trim().slice(0, 200), { cause: error }); });
    if(data.exceptionDetails)throw Error(data.exceptionDetails.exception?.description||data.exceptionDetails.text);
    return data.result.value;
  };
  await call('Page.enable');await call('Runtime.enable');
  await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  await call('Emulation.setDeviceMetricsOverride',{width:1440,height:1100,deviceScaleFactor:1,mobile:false});
  return {call,evaluate,errors,contexts};
}
test('Edge verifies spatial actions, invitations, partner targeting and 20 warm returns',
  { skip: !existsSync(edge), timeout: 90000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-46a-invite-'));
  const screenshots = process.env.STARPORT_WORLD_SCREENSHOTS;
  const registry = { list: async () => [{ ...PROVIDERS.codex, installed: true }], resolve: () => ({}),
    probe: async () => ({ loggedIn: true, nativeAutoReview: true }), record() {} };
  const hub = createHub({ dataDir: join(dir, 'data'), port: 0, mobilePort: 0, registry });
  t.after(() => hub.close());
  const project = hub.store.workbench.create({ name: 'Invitation test', workspace: dir });
  const chat = hub.store.newChat({ project_id: project.id, project_bound: 1, world_visible: 1, title: 'Invitation test', workspace: dir, provider: 'codex' });
  const lead = hub.workflows.createCompanion({ name: 'Review partner', provider: 'codex' }, { id: 'test_lead' }).id;
  const worker = hub.workflows.createCompanion({ name: 'Inviting partner', provider: 'codex', bondPack: { schemaVersion: 1, personality: 'cool' } }, { id: 'test_worker' }).id;
  hub.intimacy.ensureTx(worker, new Date().toISOString());
  hub.store.db.prepare('UPDATE companion_bonds SET points=?,level=5 WHERE companion_id=?')
    .run(BOND_LEVELS[4].points, worker);
  const port = await hub.listen();
  const origin = 'http://127.0.0.1:' + port;
  const headers = { 'X-Hub-Token': hub.token, 'content-type': 'application/json', Origin: origin };
  const fish = hub.workflows.createCompanion({ name: 'DeepSeek', provider: 'deepseek' }, { id: 'default_deepseek' }).id;
  for (const companionId of [lead, worker, fish]) {
    const response = await fetch(origin + '/api/world/default-roster',
      { method: 'POST', headers, body: JSON.stringify({ companionId }) });
    assert.ok(response.ok, await response.text());
  }
  const portrait = await readFile(new URL('../public/world/assets/gpt_idle.png', import.meta.url));
  const portraitResponse = await fetch(origin + '/api/world/portrait', { method: 'POST', headers,
    body: JSON.stringify({ companionId: worker, name: 'invitation-test.png', data: 'data:image/png;base64,' + portrait.toString('base64') }) });
  assert.ok(portraitResponse.ok, await portraitResponse.text());
  const {evaluate:ev,call,errors,contexts}=await browser(t,join(dir,'browser'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 8 }));
  const js=JSON.stringify;
  const d='document.querySelector("#world-frame").contentDocument';
  const w='document.querySelector("#world-frame").contentWindow';
  const check=(expr,label)=>until(()=>ev(expr),label);
  const click=async(sel,documentExpr='document')=>{
    await check('!!'+documentExpr+'?.querySelector('+js(sel)+')','Control exists: '+sel);
    const point=await ev('(()=>{const node='+documentExpr+'.querySelector('+js(sel)+'); node.scrollIntoView({block:"nearest"}); const r=node.getBoundingClientRect();const frame='+documentExpr+'.defaultView.frameElement?.getBoundingClientRect();return {x:r.left+r.width/2+(frame?.left||0),y:r.top+r.height/2+(frame?.top||0),size:r.width*r.height};})()');
    assert.ok(point.size,'Visible: '+sel);
    for(const type of ['mousePressed','mouseReleased'])await call('Input.dispatchMouseEvent',{type,x:point.x,y:point.y,button:'left',clickCount:1});
  };
  const press=async(key,code='Key'+key.toUpperCase(),extra={})=>{
    await call('Input.dispatchKeyEvent',{type:'keyDown',key,code,...extra});
    await call('Input.dispatchKeyEvent',{type:'keyUp',key,code,...extra});
  };
  const capture=async(name,clip)=>{
    if (!screenshots) return;
    const {data}=await call('Page.captureScreenshot',{format:'png',fromSurface:true,clip});
    await writeFile(join(screenshots,name+'.png'),Buffer.from(data,'base64'));
  };
  console.log('isolated hub port',port);
  await call("Page.addScriptToEvaluateOnNewDocument",{source:"localStorage.setItem('starport-language','en'); if(!localStorage.getItem('starport-world-keybinds')) localStorage.setItem('starport-world-keybinds',JSON.stringify({forward:'KeyW',back:'KeyS',left:'KeyA',right:'KeyD',interact:'KeyH',cycleTarget:'KeyQ'}))"}); await call('Page.navigate',{url:origin});
  await check('typeof openChat==="function" && state.chats.length','Desktop ready');
  await ev('openChat('+js(chat.id)+')');
  await click('#theme-cover-button');
  await check('!document.querySelector("#world-dock").hidden && !'+d+'?.querySelector("#system-btn")?.disabled && '+w+'.location.pathname==="/world/"','World ready');
  const {frameTree}=await call('Page.getFrameTree');
  const frameId=frameTree.childFrames.find(row=>new URL(row.frame.url).pathname==='/world/').frame.id;
  await until(()=>contexts.has(frameId),'Default frame context exists');
  const main = await readFile(new URL('../public/world/main.js', import.meta.url), 'utf8');
  const sceneModule = main.match(/from '\.\/(scenes\/living-room\.js[^']*)'/)?.[1];
  assert.ok(sceneModule, 'Living room scene module is imported by the entry point');
  await ev(`(async () => {
    const { LivingRoomScene } = await import(${js('/world/' + sceneModule)});
    const render = LivingRoomScene.prototype.render;
    const fixedUpdate = LivingRoomScene.prototype.fixedUpdate;
    LivingRoomScene.prototype.fixedUpdate = function (dt) {
      const hold = this.qaHoldGesture;
      const gesture = this.player.gesture;
      if (hold && gesture?.name === hold.name && this.time - gesture.since >= hold.age) return;
      return fixedUpdate.call(this, dt);
    };
    LivingRoomScene.prototype.render = function (...args) {
      window.__acceptScene = this;
      return render.apply(this, args);
    };
  })()`, contexts.get(frameId));
  await check(w+'.__acceptScene?.companions.some(a=>a.resident.companionId==='+js(worker)+')','Both actors loaded');
  await ev(d+'.querySelector("#system-btn").click()');
  assert.equal(await ev(d+'.querySelector(".world-audio-settings legend").textContent'), 'Sound');
  assert.equal(await ev(d+'.querySelectorAll("[data-esc-ambiance]").length'), 0);
  assert.equal(await ev(d+'.querySelector("#world-ambiance-description")'), null);
  assert.equal(await ev(d+'.querySelector("#audio-pin-setting").disabled'), false);
  await ev(d+'.querySelector("#system-btn").click()');
  const loadedModule = (path, entry = false) => ev(`${w}.performance.getEntriesByType("resource").some(({name}) => {
    const url = new URL(name);
    return url.pathname === ${js(path)} && (${entry} ? /^[0-9a-f]{16}$/.test(url.searchParams.get("v")) : !url.search);
  })`);
  const maskModules = await ev(`${w}.performance.getEntriesByType('resource')
    .map(entry => new URL(entry.name)).filter(url => url.pathname === '/world/engine/alpha-mask.js')
    .map(url => url.href)`);
  assert.equal(new Set(maskModules).size, 1, 'the room loads a single alpha-mask module URL');
  assert.ok(await loadedModule('/world/main.js', true),'Edge loads the refreshed entry');
  assert.ok(await loadedModule('/world/scenes/living-room.js'), 'Edge loads the refreshed scene');
  for (const path of ['/world/engine/hand-train.js', '/world/scenes/room-bond-interactions.js']) {
    assert.ok(await loadedModule(path), 'Edge loads the refreshed ' + path);
  }
  const moduleUrls = await ev(`${w}.performance.getEntriesByType('resource')
    .map(({name}) => new URL(name))
    .filter(url => url.pathname.startsWith('/world/') && url.pathname.endsWith('.js'))
    .map(url => [url.pathname, url.search])`);
  const versionsByModule = new Map();
  for (const [path, version] of moduleUrls) {
    if (!versionsByModule.has(path)) versionsByModule.set(path, new Set());
    versionsByModule.get(path).add(version);
  }
  for (const [path, versions] of versionsByModule) {
    assert.equal(versions.size, 1, 'single module URL for ' + path);
  }
  for (const path of ['scenes/living-room', 'engine/interaction-pose',
    'engine/hand-train', 'engine/play-shows', 'engine/play-props', 'engine/tietie', 'catalog']) {
    assert.deepEqual([...versionsByModule.get('/world/' + path + '.js')], ['']);
  }
  assert.ok(await loadedModule('/world/engine/bond-pack.js'),'Edge loads the refreshed dialogue');
  assert.ok(await loadedModule('/world/engine/rig.js'),'Edge loads the refreshed rig');
  await ev(`(async () => {
    const rig = performance.getEntriesByType('resource').find(({name}) => {
      const url = new URL(name);
      return url.pathname === '/world/engine/rig.js' && !url.search;
    });
    window.__acceptLayerContains = (await import(rig.name)).layerContains;
  })()`, contexts.get(frameId));
  const scene=w+'.__acceptScene';
  const actor = scene+'.companions.find(a=>a.resident.companionId==='+js(worker)+')';
  const fixture = (target = actor) => ev(`(() => {
    const s = ${scene}, a = ${target}, p = s.player;
    s.intimacyAt = s.greetAt = s.socialAt = Infinity;
    for (const row of [p, a]) {
      s.releaseSeat(row);
      row.route = [];
      row.walkGoal = null;
      row.nextAction = Infinity;
      row.actionTimer = 0;
      row.intimacy = null;
    }
    a.mood.value = 'idle';
    for (const [x, y] of [[0, 62], [62, 0], [-62, 0], [0, -62]]) {
      const point = { x: a.x + x, y: a.y + y };
      const safe = s.safeLanding(point, p.radius);
      if (Math.hypot(safe.x - point.x, safe.y - point.y) >= 2) continue;
      if (s.actors.some(b => b !== p && Math.hypot(b.x - point.x, b.y - point.y) <= b.radius + p.radius)) continue;
      Object.assign(p, point);
      Object.assign(p.previous, point);
      s.resetInteraction();
      s.interactionHeading = { x: -x / 62, y: -y / 62 };
      return;
    }
    throw Error('No walkable fixture position near ' + a.label);
  })()`);
  await ev('Object.assign('+scene+'.player,{x:115,y:664,route:[],walkGoal:null})');
  await ev(d+'.querySelector("#viewport-wrap").focus()');
  await press('g');
  const guide = d+'.querySelector("#bond-guide")';
  const overview = guide+'.querySelector("[data-journal-overview]")';
  const pressed = guide+'.querySelector("[data-journal-roster] [aria-pressed=true]")';
  const profile = guide+'.querySelector("#journal-partner-title")';
  await check(guide+'.open && !'+overview+'.hidden','G opens room bond overview');
  assert.equal(await ev('!!'+pressed), false);
  assert.equal(await ev(overview+'.querySelector("[data-journal-count]").textContent'), '3');
  assert.equal(await ev(d+'.activeElement.dataset.partner'), lead);
  await capture('bond-overview');
  await press('ArrowDown', 'ArrowDown');
  await check(profile+'?.textContent === "Inviting partner"','ArrowDown selects the second partner');
  assert.equal(await ev(pressed+'.dataset.partner'), worker);
  assert.equal(await ev(overview+'.hidden'), true);
  await capture('bond-profile');
  await press('Escape', 'Escape');
  await check('!'+guide+'.open','Escape closes the journal');
  await click('#bond-guide-btn',d);
  await check(pressed+'?.dataset.partner === '+js(lead),'Toolbar retains the default profile');
  await click('#bond-guide [data-close]',d);

  const fishActor = scene + '.companions.find(a => a.resident.companionId === ' + js(fish) + ')';
  await fixture(fishActor);
  await press('g');
  await check(guide+'.open && '+pressed+'?.dataset.partner === '+js(fish),'G opens the explicitly invited DeepSeek profile');
  await click('#bond-guide [data-close]',d);

  await fixture();
  await press('g');
  await check(guide+'.open && '+pressed+'?.dataset.partner === '+js(worker),'Focused G opens the selected profile');
  await click('#bond-guide [data-close]',d);

  const leadActor = scene+'.companions.find(a=>a.resident.companionId==='+js(lead)+')';
  const viewport = d+'.querySelector("#viewport-wrap")';
  const act = async action => {
    const code = await ev(scene+'.state.keybinds['+js(action)+']');
    await press(code.slice(3).toLowerCase(), code);
  };
  const placeActors = async setup => {
    await ev(`(() => {
    const s=${scene}, a=${actor}, b=${leadActor}, p=s.player;
    const set = (row,x,y) => {
      s.releaseSeat(row);
      Object.assign(row,{x,y,route:[],walkGoal:null,intimacy:null,reaction:null,dash:null,nextAction:Infinity,actionTimer:0,planAt:Infinity});
      Object.assign(row.previous,{x,y});
    };
    s.intimacyAt=s.greetAt=s.socialAt=Infinity;
    s.effects.effects=[];
    for (const row of s.companions) {
      set(row, 1060, 520);
      if (row.mood) row.mood.value = 'idle';
    }
    set(p,595,610); set(a,675,610); set(b,649,664);
    s.resetInteraction(); s.interactionHeading={x:1,y:0}; p.facing=p.visualFacing=1;
    ${setup}
    s.qaBeforePlacement = s.renderedSprites;
    })()`);
    await check(`${scene}.renderedSprites && ${scene}.renderedSprites !== ${scene}.qaBeforePlacement`,
      'The fixture placement is visible before input');
  };
  const armPixels = () => ev(`(() => {
    const s=${scene};
    const row=s.renderedSprites.find(row=>row.entity.original===s.player);
    const canvas=${d}.querySelector('#world-canvas').getBoundingClientRect();
    const frame=${w}.frameElement.getBoundingClientRect();
    const {scale,offset}=s.context.camera;
    const origin={x:frame.left+canvas.left+offset.x,y:frame.top+canvas.top+offset.y};
    const point=([a,b,c,d,e,f], [x,y]) => ({
      x:origin.x+(a*x+c*y+e)*scale,
      y:origin.y+(b*x+d*y+f)*scale,
    });
    const arms = {};
    const head=row.transform.layers.find(layer=>layer.id==='head');
    for (const id of ['arm_l','arm_r']) {
      const part=s.rigFor(s.player).parts.find(part=>part.id===id);
      const shoulder=part.pivot.map((value,i)=>value-part.cropOffset[i]);
      const layer=row.transform.layers.find(layer=>layer.id===id);
      const palm=row.transform.layers.find(layer=>layer.id===id && layer.palm);
      // Keep the original fingertip measurement for one-piece gestures.
      const tip=palm.segment ? palm.palm : (id==='arm_l'?[26,280]:[130,287]);
      const handPixel=point(palm.matrix,tip);
      const worldHand={x:(handPixel.x-origin.x)/scale,y:(handPixel.y-origin.y)/scale};
      arms[id]={shoulder:point(layer.matrix,shoulder),hand:handPixel,
        articulated:palm.segment==='fore' && layer.segment==='upper',headCoversHand:${w}.__acceptLayerContains(head,worldHand)};
    }
    return {arms, scale, age:row.entity.gesture?.age, amount:row.entity.gesture?.amount};
  })()`);
  const canvasClick = async (target, button) => {
    const point = await ev(`(() => {
      const s=${scene}, row=s.renderedSprites.find(row=>row.entity.original===${target});
      const at=row.transform.layers ? {x:row.entity.x,y:row.bounds.y+row.bounds.height*.5} :
        {x:row.bounds.x+row.bounds.width*.5,y:row.bounds.y+row.bounds.height*.5};
      const canvas=${d}.querySelector('#world-canvas').getBoundingClientRect();
      const frame=${w}.frameElement.getBoundingClientRect();
      const {scale,offset}=s.context.camera;
      return {x:frame.left+canvas.left+offset.x+at.x*scale,y:frame.top+canvas.top+offset.y+at.y*scale};
    })()`);
    for (const type of ['mousePressed','mouseReleased']) await call('Input.dispatchMouseEvent',{type,...point,button,clickCount:1});
  };
  const waitPose = (name) => check(`${scene}.renderedSprites.some(row=>row.entity.original===${scene}.player && row.entity.gesture?.name===${js(name)})`, 'Render '+name);
  const capturePeak = async (action, name, file) => {
    const age = {reach:.27,poke:.09,boo:.21}[name];
    await check(`${scene}.renderedSprites?.some(row=>row.entity.original===${scene}.player && row.transform.layers?.some(layer=>layer.id==='head'))`,
      'Player rig assets are decoded before taking joint measurements');
    await ev(scene+'.qaHoldGesture='+js({name,age}));
    try {
      await act(action);
      await check(`${scene}.renderedSprites.some(row => row.entity.original === ${scene}.player &&
        row.entity.gesture?.name === ${js(name)} && row.entity.gesture.age >= ${age})`, 'Render peak '+name);
      const pixels=await armPixels();
      assert.ok(pixels.age < age + .025, 'Capture the first frame at the requested peak');
      assert.equal(pixels.amount,1,'The frozen frame is on the full-extension hold');
      await capture(file);
      if (screenshots) await writeFile(join(screenshots,file+'.json'),JSON.stringify(pixels));
      return pixels;
    } finally {
      await ev(scene+'.qaHoldGesture=null');
    }
  };
  const armVector = (pixels, id) => {
    const {hand,shoulder}=pixels.arms[id];
    return {x:(hand.x-shoulder.x)/pixels.scale,y:(hand.y-shoulder.y)/pixels.scale};
  };
  assert.equal(await ev(d+'.querySelector("#interact-group,#interact-list,#interact-cycle-btn")===null'), true);
  assert.deepEqual(await ev(`(() => {
    const {forward,right,interact,secondary,furniture,lightChat,cycleTarget}=${scene}.state.keybinds;
    return [forward,right,interact,secondary,furniture,lightChat,cycleTarget];
  })()`), ['KeyW','KeyD','KeyH','KeyR','KeyE','KeyX','KeyQ']);

  await placeActors('set(a,890,610); set(b,1020,470)');
  await ev(viewport+'.focus()');
  const reach = await capturePeak('interact','reach','space-empty-f');
  // Let the scene's actual expiry loop run beyond the former .54 s cutoff.
  await ev(scene+'.qaHoldGesture='+js({name:'reach',age:.76}));
  await act('interact');
  await check(scene+'.renderedSprites.some(row=>row.entity.original==='+scene+'.player && row.entity.gesture?.age>=.76)', 'Wave survives through its release');
  const bends=await ev(`(()=>{
    const s=${scene}, g=s.player.gesture, saved=g.since;
    try {
      return [.18,.315,.45,.585,.72,.045,.11,.80,.86,.883,.075].map(age=>{
        g.since=s.time-age;
        const layers=s.spriteRows(1).rows.find(row=>row.entity.original===s.player).transform.layers;
        const arm=s.rigFor(s.player).parts.find(p=>p.id==='arm_l');
        const base=layers.find(l=>l.id===arm.id && l.segment==='upper');
        const upper=layers.find(l=>l.id===arm.id && l.segment==='upper-front');
        const fore=layers.find(l=>l.id===arm.id && l.segment==='fore');
        const at=(layer,[x,y])=>{
          const [a,b,c,d,e,f]=layer.matrix;
          return {x:a*x+c*y+e,y:b*x+d*y+f};
        };
        const shoulder=at(upper,arm.pivot.map((v,i)=>v-arm.cropOffset[i]));
        const elbow=at(upper,arm.elbow), palm=at(fore,fore.palm);
        const angle=(a,b)=>Math.atan2(b.x-a.x,b.y-a.y);
        const torso=layers.find(l=>l.id==='torso'), head=layers.find(l=>l.id==='head');
        const body=s.rigFor(s.player).parts.find(p=>p.id==='torso');
        const socket=at(torso,arm.pivot.map((v,i)=>v-body.cropOffset[i]));
        const foreBase=layers.find(l=>l.id===arm.id && l.segment==='fore-base');
        const outer=layers.find(l=>l.id===arm.id && l.segment==='outer-sleeve');
        return {opacities:[upper.opacity,outer.opacity,fore.opacity], overlay:upper.opacity,
          baseOrdered:foreBase.opacity===1 && layers.indexOf(base)+1===layers.indexOf(foreBase) && layers.indexOf(foreBase)+1===layers.indexOf(torso),
          ordered:layers.indexOf(base)<layers.indexOf(torso) && layers.indexOf(torso)<layers.indexOf(upper) && layers.indexOf(upper)<layers.indexOf(head) && layers.indexOf(head)<layers.indexOf(fore),
          offset:Math.hypot(socket.x-shoulder.x,socket.y-shoulder.y),upper:angle(shoulder,elbow),bend:angle(elbow,palm)-angle(shoulder,elbow),
          height:shoulder.y-palm.y,covered:${w}.__acceptLayerContains(layers.find(l=>l.id==='head'),palm)};
      });
    } finally {g.since=saved;s.qaHoldGesture=null;}
  })()`);
  assert.deepEqual(bends.slice(5,10).map(frame=>frame.overlay),[0,1,1,0,0]);
  assert.ok(bends.at(-1).overlay>0 && bends.at(-1).overlay<1);
  for (const frame of bends) {
    assert.ok(frame.baseOrdered && frame.ordered && frame.offset<=.751);
    assert.deepEqual(frame.opacities,Array(3).fill(frame.overlay));
  }
  for (const [i,frame] of bends.slice(0,5).entries()) {
    assert.ok(frame.ordered && frame.offset<=.751,JSON.stringify(frame));
    assert.equal(frame.overlay,1);
    assert.ok(frame.bend > .08 && frame.bend < .35,JSON.stringify(frame));
    assert.ok(frame.height > 2 && !frame.covered,JSON.stringify(frame));
    if (i) {
      const travel=(frame.upper-bends[i-1].upper)*(i%2 ? -1 : 1);
      assert.ok(travel>.59 && travel<.81,JSON.stringify(bends));
    }
  }
  const poke = await capturePeak('secondary','poke','space-empty-d-poke');
  const boo = await capturePeak('secondary','boo','space-empty-d-boo');
  const leadReach=armVector(reach,'arm_l'), leadPoke=armVector(poke,'arm_l'), rearPoke=armVector(poke,'arm_r');
  assert.ok(reach.arms.arm_l.articulated && leadReach.x > 18 && !reach.arms.arm_l.headCoversHand && leadReach.y < 0,JSON.stringify(leadReach));
  assert.ok(leadPoke.x > 30 && Math.abs(leadPoke.y) < 4,JSON.stringify(leadPoke));
  assert.ok(rearPoke.x < -21 && rearPoke.y > 21,JSON.stringify(rearPoke));
  assert.ok(leadPoke.y > leadReach.y + 4,'Poke extends at shoulder height below the wave');
  for (const id of ['arm_l','arm_r']) {
    const arm=armVector(boo,id);
    assert.ok(arm.y < -20 && arm.x*(id === 'arm_l' ? 1 : -1) > 21,JSON.stringify(arm));
    assert.equal(boo.arms[id].headCoversHand,false,'Boo keeps each raised hand clear of the hair');
  }

  await placeActors('set(a,890,610); set(b,1020,470); s.interactionHeading={x:-1,y:0}; p.facing=p.visualFacing=p.previous.visualFacing=-1;');
  const leftReach = await capturePeak('interact','reach','space-empty-f-left');
  const leftPoke = await capturePeak('secondary','poke','space-empty-d-poke-left');
  const leftBoo = await capturePeak('secondary','boo','space-empty-d-boo-left');
  assert.ok(leftReach.arms.arm_l.articulated && !leftReach.arms.arm_l.headCoversHand && armVector(leftReach,'arm_l').x < -18 && armVector(leftReach,'arm_l').y < 0);
  assert.ok(armVector(leftPoke,'arm_l').x < -30 && Math.abs(armVector(leftPoke,'arm_l').y) < 4);
  for (const id of ['arm_l','arm_r']) {
    assert.ok(armVector(leftBoo,id).y < -20);
    assert.equal(leftBoo.arms[id].headCoversHand,false);
  }

  await placeActors('a.resident.bondPack={personality:"cool"};');
  await check(scene+'.getBondTarget()==='+actor,'Default partner in front');
  await press('q');
  assert.equal(await ev(scene+'.interaction.selected != null && '+scene+'.interaction.selected !== '+actor), true);
  const selection = await ev(scene+'.interactionId('+scene+'.interaction.selected)');
  await call('Input.dispatchMouseEvent',{type:'mouseWheel',x:600,y:500,deltaX:0,deltaY:120});
  assert.equal(await ev(scene+'.interactionId('+scene+'.interaction.selected)'), selection);
  await press('Q', 'KeyQ', { modifiers: 8 });
  assert.equal(await ev(scene+'.getBondTarget()==='+actor),true);
  const hitReach = await capturePeak('interact','reach','space-crowd-f');
  assert.ok(armVector(hitReach,'arm_l').y < 0);
  await check(actor+'.userPatUntil > '+scene+'.time','F pats the partner in front');
  assert.ok(await ev(scene+'.effects.effects.filter(fx=>fx.text==="♥").length>=2'));
  await ev(leadActor+'.reaction={text:"Finishing this thought",until:'+scene+'.time+4,autonomous:true}');
  await act('lightChat');
  assert.equal(await ev(leadActor+'.reaction?.text'), 'Finishing this thought');
  await check(d+'.querySelector("[data-chat-name]").textContent==="Inviting partner"','S-equivalent opens with the spatial focus');
  await call('Input.insertText',{text:'Draft stays'});
  await click('[data-chat-partner]',d);
  await capture('space-chat-partner-picker');
  await click('[data-chat-partners] button:not([aria-pressed=true])',d);
  assert.equal(await ev(d+'.querySelector("#world-light-chat input").value'),'Draft stays');
  assert.notEqual(await ev(d+'.querySelector("[data-chat-name]").textContent'),'Inviting partner');
  await press('Escape','Escape');

  await placeActors('');
  await canvasClick(actor,'right');
  await check(guide+'.open && '+pressed+'?.dataset.partner === '+js(worker),'Right-click opens the named partner');
  await click('#bond-guide [data-close]',d);
  await placeActors('set(a,785,610)');
  await canvasClick(actor,'left');
  await check(actor+'.userPatUntil > '+scene+'.time','Left-click walks and then pats');

  await placeActors('set(a,695,657); set(b,555,730); a.resident.bondPack={personality:"cool"}; a.mood.value=b.mood.value="pensive";');
  await ev(scene+'.context.autonomousRandom = () => .75');
  const hitPoke = await capturePeak('secondary','poke','space-hit-d-one');
  assert.ok(Math.abs(armVector(hitPoke,'arm_l').y) < 4);
  await check(actor+'.intimacy?.name==="tease"','First hit startles');
  const hitBoo = await capturePeak('secondary','boo','space-hit-d-two');
  assert.ok(['arm_l','arm_r'].every(id=>armVector(hitBoo,id).y < -20));
  await check(actor+'.intimacy?.name==="tease_warning" && '+leadActor+'.intimacy?.name==="tease"','Second hit warns the target and startles the bystander');
  assert.ok(!await ev(leadActor+'.intimacy?.bubble?.text'), 'The bystander reacts without a line');
  await act('secondary'); await waitPose('taunt');
  assert.equal(await ev(scene+'.lightChatShow?.name'), 'bonk_flatten', 'Third hit uses the existing show');
  await capture('space-hit-d-three');
  await check(scene+'.lightChatShow?.phase==="impact"','Show reaches impact');
  await delay(90);
  await capture('space-bonk-impact');
  await check('!'+scene+'.lightChatShow && !'+scene+'.lightChatLocksPlayer()','Show clears and gives input back');

  await placeActors('a.resident.bondPack={personality:"cool"}; a.mood.value="pensive";');
  await ev(`(() => {
    const s=${scene}, ctx=s.context.canvas.getContext('2d'), fillText=ctx.fillText;
    s.qaBubbleTexts=new Set();
    ctx.fillText=function(text, ...args) {
      s.qaBubbleTexts.add(text);
      return fillText.call(this,text,...args);
    };
    s.stopQaBubbleCapture=()=>{ctx.fillText=fillText;delete s.qaBubbleTexts;};
  })()`);
  await act('secondary');
  await check(`["What.","Your hand.","…Bored?"].some(text=>${scene}.qaBubbleTexts.has(text))`,
    'D draws a localized personality line on the English canvas');
  await placeActors('');
  await ev(`${scene}.removeQaBubbleResolver=${scene}.context.hooks.registerResolver('bubble', ctx=>
    ctx.source==='tease' ? {text:'……手。', duration:1.32, tone:'soft'} : null)`);
  await act('secondary');
  await check(`${scene}.qaBubbleTexts.has('……手。')`, 'A custom bubble with a dictionary key retains the original text');
  await ev(`${scene}.removeQaBubbleResolver();${scene}.stopQaBubbleCapture()`);

  const music = w+'.StarportMusic';
  await ev(music+'.quickWorldPlayback({playOnly:true})');
  await check(music+'.isPlaying()', 'The actual music player starts playback');
  await placeActors(`
    const speaker=s.furniture.find(row=>row.kind==='music-speaker');
    const slot=s.usableSlots(a,speaker)[1];
    set(a,slot.seat.x,slot.seat.y); a.seat={item:speaker,slot}; a.musicListening=true;
    set(p,slot.exit.x+55,slot.exit.y); set(b,800,610);
    s.interactionHeading={x:-1,y:0}; p.facing=p.visualFacing=-1;
    a.musicNoteAt=0;
  `);
  const listenerNote = `${scene}.effects.effects.find(fx=>fx.listener===${actor})`;
  await check(`!!(${listenerNote})`, 'The room loop generates a listening note during playback');
  assert.equal(await ev(scene+'.getActionTarget("secondary")?.id'), await ev(actor+'.id'),
    JSON.stringify(await ev(`(() => {
      const s=${scene}, a=${actor};
      return {x:a.x,y:a.y,player:[s.player.x,s.player.y],near:s.canUserPat(a),secondary:s.secondaryAction(a),
        alignment:s.forwardAlignment(a),listening:a.musicListening,seat:a.seat?.item.kind,activity:a.activity,
        target:s.getActionTarget('secondary')?.id};
    })()`)));
  await act('secondary');
  const musicScare = await ev(`(() => {
    const s=${scene}, a=${actor};
    const notes=s.effects.effects.filter(fx=>['♪','♫'].includes(fx.text));
    return { listening:a.musicListening, gesture:s.player.gesture?.name,
      original:notes.some(fx=>fx.listener===a), burst:notes.filter(fx=>Math.abs(fx.vx)>12).map(fx=>fx.vx) };
  })()`);
  assert.deepEqual(musicScare,{listening:false,gesture:'poke',original:false,burst:[-144,-48,48,144]},'The listener’s original note is replaced by four scattered notes');
  assert.ok(['Whoa, you scared me!', 'Hey, it was just getting to the chorus!', 'I nearly threw my headphones off!']
    .includes(await ev(actor+'.reaction.text')));
  await capture('space-music-scare');
  await act('secondary'); await act('secondary');
  await check(scene+'.handTrain.has('+actor+')','Idle listener joins the train at the third hit');
  await check('!'+actor+'.seat && !'+actor+'.transition','Listener exits safely');
  await ev(scene+'.handTrain.clear()');
  assert.equal(await ev(music+'.isPlaying()'), true, 'Scaring the listener leaves playback running');
  await ev(music+'.quickWorldPlayback()');
  await check('!'+music+'.isPlaying()', 'Pause playback before verifying the invitation starts it');
  await placeActors(`
    const sofa=s.furniture.find(row=>row.kind==='lounge-sofa');
    const slot=s.usableSlots(p,sofa)[0];
    set(p,slot.seat.x,slot.seat.y); p.seat={item:sofa,slot};
    set(a,sofa.x+88,sofa.y+60); set(b,995,576);
  `);
  const seatedSnapshot = (name, age) => ev(`(() => {
    const s=${scene}, p=s.player, tick=s.fixedUpdate;
    const seat=p.seat, origin=[p.x,p.y], depth=s.depth(p), start=p.gesture;
    s.fixedUpdate=function (...args) {
      const gesture=p.gesture;
      if (gesture!==start && gesture?.name===${js(name)} && this.time-gesture.since>=${age}) return;
      tick.apply(this,args);
    };
    ${w}.seatedSnapshot={
      stable: () => p.seat===seat && p.x===origin[0] && p.y===origin[1] && s.depth(p)===depth,
      resume: () => { s.fixedUpdate=tick; },
    };
  })()`);
  const seatedPeak = async (name, age, direction, screenshot) => {
    await seatedSnapshot(name, age);
    await act('interact');
    await check(`${scene}.renderedSprites.some(row=>row.entity.original===${scene}.player &&
      row.entity.gesture?.name===${js(name)} && row.entity.gesture.age>=${age})`, 'Reach peak');
    const proof = await ev(`(() => {
      const s=${scene}, snapshot=${w}.seatedSnapshot;
      const row=s.renderedSprites.find(row=>row.entity.original===s.player);
      const layers=row.transform.layers ?? [];
      const arm=layers[1], m=arm?.matrix;
      const tip=m ? m[4]+m[0]*arm.asset.width*.43+m[2]*arm.asset.height*.65 : row.entity.x;
      const seatPat=row.entity.gesture?.name==='seat-pat';
      const seam=seatPat && (row.entity.x + row.entity.gesture.target.x)/2;
      return { stable:snapshot.stable(), touchesCushion:!seatPat ||
        Math.abs(row.transform.seatPatContact.x-seam)<12, layers:layers.map(layer=>layer.id),
        reaches:${direction}*(tip-row.entity.x)>18, depth:row.entity.depth===s.depth(s.player)};
    })()`);
    assert.deepEqual(proof,{stable:true,touchesCushion:true,layers:['seated-body','seated-forearm'],reaches:true,depth:true});
    await capture(screenshot);
    if (screenshots) {
      const clip = await ev(`(() => {
        const s=${scene}, frame=${w}.frameElement.getBoundingClientRect();
        const {x,y}=s.furniture.find(item=>item.kind==='lounge-sofa');
        const {scale,offset}=s.context.camera;
        return {x:frame.left+offset.x+(x-150)*scale, y:frame.top+offset.y+(y-190)*scale,
          width:300*scale, height:210*scale, scale:2};
      })()`);
      await capture(screenshot+'-detail',clip);
    }
    await ev(w+'.seatedSnapshot.resume()');
  };
  await seatedPeak('seat-pat', .28, 1, 'space-sofa-pat-peak');
  await check(actor+'.seat?.item.kind==="lounge-sofa"','Solo F invites a partner to sit');
  await seatedPeak('reach', .25, 1, 'space-sofa-shared-reach-peak');
  await check(`!${scene}.renderedSprites.find(row=>row.entity.original===${scene}.player)?.transform.layers`, 'F restores the sitting sprite');
  await act('secondary'); await waitPose('shoulder');
  await check(scene+'.renderedSprites.find(row=>row.entity.original==='+scene+'.player).transform.layers?.[1]?.id==="seated-forearm"',
    'The seated shoulder bump keeps its seated forearm and body layers');
  await capture('space-sofa-shoulder');
  await act('secondary'); await act('secondary');
  await check(actor+'.interactionBeat?.name==="tease_playful"','Seated D3 uses a small happy reaction');
  await check('!'+scene+'.lightChatShow && !'+scene+'.handTrain.members.length && '+actor+'.seat?.item.kind==="lounge-sofa" && '+
    scene+'.player.seat?.item.kind==="lounge-sofa"','Seated D3 keeps both seats and does not start the train');
  await placeActors(`
    const sofa=s.furniture.find(row=>row.kind==='lounge-sofa');
    const slot=s.usableSlots(p,sofa)[1];
    set(p,slot.seat.x,slot.seat.y); p.seat={item:sofa,slot};
    set(a,sofa.x-76,sofa.y+30); set(b,995,576);
  `);
  await seatedPeak('seat-pat', .28, -1, 'space-sofa-pat-left-peak');

  const seatModule = await readFile(new URL('../public/world/scenes/living-room.js', import.meta.url), 'utf8');
  const seatPath = seatModule.match(/from '(\.\.\/engine\/seated-reach\.js[^']*)'/)[1].replace('..', '/world');
  const allSeatPats = await ev(`(async () => {
    const { seatedReachTransform, SEAT_PAT_DURATION, seatPatBeat } = await import(${js(seatPath)});
    const names = ['protagonist','claude','gemini','glm','gpt','grok','hunyuan','kimi','minimax','qwen','xiaofeiyu'];
    const failures = [];
    for (const name of names) {
      const id = name+'_sit', image = new Image();
      image.src='/world/assets/'+id+'.webp'; await image.decode();
      const { width, height } = image;
      const asset={id,image,width,height};
      if (name === 'minimax' || name === 'glm') {
        for (const scaleX of [-1, 1]) {
          const rest = { x:0, y:0, scaleX, scaleY:1, rotation:0, box:{x:0,y:0,width,height} };
          const pat = age => ({name:'seat-pat', age, direction:{x:scaleX}});
          for (const gesture of [null, {name:'reach', age:.28}, pat(0), pat(.002), pat(SEAT_PAT_DURATION)]) {
            if (seatedReachTransform(asset, rest, gesture) !== rest) failures.push([name,scaleX,'idle rotated']);
          }
          const contact = seatedReachTransform(asset, rest, pat(.28));
          if (contact.scaleX !== -scaleX || !contact.seatPatContact || contact.layers?.length !== 2) {
            failures.push([name,scaleX,'active pat']);
          }
        }
      }
      for (const side of [-1,1]) {
        const t={x:0,y:0,scaleX:1,scaleY:1,rotation:0,box:{x:0,y:0,width,height}};
        const sample=age => seatedReachTransform(asset,t,{name:'seat-pat',age,direction:{x:side}});
        for (const contact of [.28,.58]) {
          const up=sample(contact-.12), down=sample(contact);
          if(up.layers?.length!==2 || down.layers?.length!==2 ||
             !Number.isFinite(down.seatPatContact?.x) || Math.abs(up.layers[1].matrix[1]-down.layers[1].matrix[1])<.02 ||
             seatPatBeat(contact).tap<.99) failures.push([name,side,contact]);
        }
        if(sample(SEAT_PAT_DURATION).layers) failures.push([name,side,'rest']);
      }
    }
    return failures;
  })()`);
  assert.deepEqual(allSeatPats, [], 'eleven seated illustrations visibly lift and lower either arm on both beats');

  // Freeze the regular clock while sampling the actual Canvas at authored phases.
  await placeActors('set(a,930,640); set(b,995,570)');
  const sceneSource = await readFile(new URL('../public/world/scenes/living-room.js', import.meta.url), 'utf8');
  const interactionModule = sceneSource.match(/from '\.\.\/(engine\/interaction-pose\.js[^']*)'/)?.[1];
  await ev(`import(${js('/world/' + interactionModule)}).then(module => {
    ${w}.qaInteractionPose = module.companionInteractionPose;
    ${w}.qaOriginalTick = ${scene}.fixedUpdate;
    ${scene}.fixedUpdate = () => {};
  })`);
  const samples = [
    ['tietie', 1.11], ['beckon', .19], ['greet', .48], ['workDone', .48], ['levelUp', .48],
    ['invite_approach', .39], ['invite_offer', .54, { hintFacing: -1, invitation: 'inviteMusic' }],
    ['contest_yield', .32], ['contest_hold', .32], ['slide', .32], ['playful', .32],
  ];
  const signatures = new Map();
  try {
    for (const [index, [name, age, fields = {}]] of samples.entries()) {
      const proof = await ev(`(() => {
        const s=${scene}, a=${fishActor}, p=s.player;
        s.effects.effects=[];
        s.releaseSeat(a);
        Object.assign(p,{x:586,y:638}); Object.assign(p.previous,{x:586,y:638});
        Object.assign(a,{x:691,y:638,facing:-1,visualFacing:-1,moveBlend:0,state:'idle',reaction:null});
        Object.assign(a.previous,{x:691,y:638,visualFacing:-1});
        const name=${js(name)}, since=s.time-${age};
        const slide=['slide','playful'].includes(name);
        a.intimacy=slide ? null : {name,since,until:s.time+1,...${js(fields)}};
        a.pushPose=slide ? 'slide' : null;
        a.pushExpression=name==='playful' ? {outcome:'playful',since,until:s.time+1} : null;
        const pose=${w}.qaInteractionPose(a,s.time);
        a.intimacyVisualX=a.previous.intimacyVisualX=pose?.x ?? 0;
        a.intimacyVisualLean=a.previous.intimacyVisualLean=pose?.lean ?? 0;
        s.stepInteractionFeedback(a);
        s.render(s.context.canvas.getContext('2d'),1);
        const row=s.renderedSprites.find(row=>row.entity.original===a);
        const {scale,offset}=s.context.camera, frame=${w}.frameElement.getBoundingClientRect();
        return {signature:JSON.stringify(row.entity.bonePose), hasJoints: !!row.entity.bonePose?.joints,
          rigged:row.transform.layers?.some(layer=>layer.id==='head'),
          depthOK:row.entity.depth===638,x:a.x,y:a.y,
          finite:[row.bounds.x,row.bounds.y,row.bounds.width,row.bounds.height].every(Number.isFinite),
          clip:{x:frame.left+offset.x+530*scale,y:frame.top+offset.y+449*scale,width:254*scale,height:220*scale,scale:2}};
      })()`);
      assert.ok(proof.hasJoints && proof.rigged && proof.finite, name + ' has a finite layered Canvas pose');
      assert.ok(proof.depthOK && proof.x === 691 && proof.y === 638, name + ' keeps the same ground point');
      signatures.set(index, proof.signature);
      await capture('phase2-' + String(index + 1).padStart(2,'0') + '-' + name, proof.clip);
    }
    const standeeSignatures = new Set();
    for (const [name, age] of [['greet', .28], ['busyPet', .19], ['workDone', .22], ['contest_yield', .32]]) {
      const proof = await ev(`(() => {
        const s=${scene}, p=s.player, a=${actor}, other=${fishActor};
        Object.assign(other,{x:985,y:655,intimacy:null});
        Object.assign(other.previous,{x:985,y:655});
        s.effects.effects=[];
        Object.assign(a,{x:691,y:638,facing:-1,visualFacing:-1,moveBlend:0,state:'idle',reaction:null});
        Object.assign(a.previous,{x:691,y:638,visualFacing:-1});
        a.intimacy={name:${js(name)},since:s.time-${age},until:s.time+1};
        const pose=${w}.qaInteractionPose(a,s.time);
        a.intimacyVisualX=a.previous.intimacyVisualX=pose?.x ?? 0;
        a.intimacyVisualLean=a.previous.intimacyVisualLean=pose?.lean ?? 0;
        s.stepInteractionFeedback(a);
        s.render(s.context.canvas.getContext('2d'),1);
        const row=s.renderedSprites.find(row=>row.entity.original===a);
        const playerRow=s.renderedSprites.find(row=>row.entity.original===p);
        const {scale,offset}=s.context.camera, frame=${w}.frameElement.getBoundingClientRect();
        return {standee:row.asset.standee, layered:!!row.transform.layers,
          signature: JSON.stringify([row.bounds.x,row.bounds.y,row.bounds.width,row.bounds.height]),
          separate:playerRow.bounds.x+playerRow.bounds.width < row.bounds.x,
          clip:{x:frame.left+offset.x+530*scale,y:frame.top+offset.y+449*scale,width:254*scale,height:220*scale,scale:2}};
      })()`);
      assert.ok(proof.standee && !proof.layered && proof.separate, name + ' animates the standee without covering the player');
      standeeSignatures.add(proof.signature);
      await capture('phase2-standee-' + name, proof.clip);
    }
    assert.equal(standeeSignatures.size, 4, 'Whole-sprite fallback uses a different silhouette for each sampled pose');
  } finally {
    await ev(`${scene}.fixedUpdate=${w}.qaOriginalTick; delete ${w}.qaInteractionPose; delete ${w}.qaOriginalTick`);
    await placeActors('');
    await ev(`for (const a of ${scene}.companions) { a.pushPose=a.pushExpression=null; }`);
  }
  assert.equal(new Set(signatures.values()).size, samples.length, 'Every sampled phase has a distinct Canvas pose');
  const samplePartner = frames => ev(`(() => {
    const s=${scene}, a=${actor}, p=s.player;
    for (let i=0;i<${frames};i++) s.qaHugTick.call(s,1/60);
    const ctx=s.context.canvas.getContext('2d'), draw=ctx.drawImage, art=[];
    ctx.drawImage=function(image,...args) {
      for (const name of ['tietieC1','tietieC2']) {
        if (image===s.context.assets.get(a.spriteSet?.[name])?.image) art.push([name,Math.sign(this.getTransform().a)]);
      }
      return draw.call(this,image,...args);
    };
    try { s.render(ctx,1); } finally { ctx.drawImage=draw; }
    const row=s.renderedSprites.find(row=>row.entity.original===a);
    const player=s.renderedSprites.find(row=>row.entity.original===p);
    const canvas=s.context.canvas.getBoundingClientRect(), frame=${w}.frameElement.getBoundingClientRect();
    const {scale,offset}=s.context.camera;
    const x=Math.min(a.x,p.x)-120, y=Math.min(a.y,p.y)-193;
    return {art,name:a.intimacy?.name ?? null, state:a.state, x:a.x, playerX:p.x, gap:Math.hypot(p.x-a.x,p.y-a.y),
      happy:row.asset===s.context.assets.get(a.spriteSet?.happy), standee:!!row.asset.standee,
      rigged:!!row.transform.layers, catchPose:player.entity.bonePose?.joints?.head?.angle,
      lean:row.entity.intimacyLean, z:row.entity.z, rotation:row.transform.rotation,
      squash:row.transform.scaleY, hearts:s.effects.effects.some(e=>e.text==='♥'),
      head:row.entity.bonePose?.joints?.head?.angle, playerZ:player.entity.z,
      clip:{x:frame.left+canvas.left+offset.x+x*scale, y:frame.top+canvas.top+offset.y+y*scale,
        width:355*scale,height:218*scale,scale:2}};
  })()`);
  for (const [id, side] of [['gpt', 1], ['kimi', -1], ['claude', 1], ['standee', -1]]) {
    await placeActors(`set(p,625,679); set(a,625+${side}*90,679); set(b,1060,562);
      for (const row of [a,p]) Object.assign(row,{vx:0,vy:0,z:0,vz:0,manualWalking:false,nudgeYield:null});
      s.interactionHeading={x:${side},y:0}; p.facing=p.visualFacing=${side};`);
    const saved = await ev(`(async () => {
      const s=window.__acceptScene, a=s.companions.find(row=>row.resident.companionId===${js(worker)});
      const data={sprites:a.spriteSet,base:a.rigBase,height:a.height,key:s.state.keybinds.interact,
        level:s.state.bonds[a.resident.companionId]?.level};
      if (${js(id)} !== 'standee') {
        const [{resolveCompanionSpriteSet}, {loadAssetImage}, {sampleAlphaMask, maskEdgeFor}, manifest] = await Promise.all([
          import('/world/catalog.js'), import('/world/engine/asset-images.js'), import('/world/engine/alpha-mask.js'),
          fetch('/world/assets/manifest.json').then(response=>response.json()),
        ]);
        const spriteSet = resolveCompanionSpriteSet({ appearance2d: ${js(id)} });
        const rig = s.context.rigs.get(spriteSet.idle);
        const ids = [...Object.values(spriteSet),rig.happyHead,...rig.parts.flatMap(part=>[part.assetId,part.bentAssetId])].filter(Boolean);
        await Promise.all(ids.filter(id=>!s.context.assets.has(id)).map(async id => {
          const entry=manifest.assets.find(entry=>entry.id===id);
          const image=await loadAssetImage(entry,AbortSignal.timeout(10000));
          s.context.assets.set(id,{...entry,image,...sampleAlphaMask(image,entry.width,entry.height,maskEdgeFor(entry))});
        }));
        a.spriteSet=spriteSet;
        a.rigBase=spriteSet.idle;
      }
      s.qaHugTick=s.fixedUpdate; s.fixedUpdate=()=>{};
      s.qaHugSync=s.syncShellState; s.syncShellState=()=>{};
      s.state.keybinds={...s.state.keybinds,interact:'KeyF'};
      a.userPatUntil=0;
      return data;
    })()`, contexts.get(frameId));
    assert.equal(saved.level, 5);
    if (id !== 'standee') await check(`(() => {
      const s=${scene}, a=${actor};
      return [a.spriteSet.idle,a.spriteSet.happy,...s.rigFor(a).parts.map(part=>part.assetId)]
        .every(id=>!!s.context.assets.get(id)?.image);
    })()`, 'Loaded art and every rig part for '+id);
    try {
      await press('f','KeyF');
      const pat = await samplePartner(10);
      assert.equal(pat.state, 'happy', id);
      assert.equal(pat.name, null);
      assert.ok(!pat.rigged && (pat.happy || pat.standee) && pat.hearts && pat.rotation === 0 && pat.squash < .94, id);
      await capture('hug-'+id+'-01-pat',pat.clip);

      await press('f','KeyF');
      const approach = await samplePartner(10);
      assert.equal(approach.name,'tietie_walk',JSON.stringify(approach));
      assert.ok(approach.gap < pat.gap && approach.gap > 54);
      assert.equal(approach.x, pat.x);
      assert.notEqual(approach.playerX, pat.playerX);
      await capture('hug-'+id+'-02-approach',approach.clip);
      const hold = await samplePartner(37);
      assert.equal(hold.name,'tietie');
      assert.deepEqual(hold.art,id==='standee'?[]:[['tietieC1',side]]);
      assert.equal(hold.rigged,id!=='standee');
      assert.ok(Math.abs(hold.lean) >= .025 && hold.z === 0 && hold.playerZ === 0 && hold.catchPose !== undefined);
      await capture('hug-'+id+'-03-hold',hold.clip);
      const nuzzle = await samplePartner(52);
      assert.deepEqual(nuzzle.art,id==='standee'?[]:[['tietieC2',side]]);
      assert.equal(nuzzle.name,'tietie');
      assert.ok(Math.abs(nuzzle.head) <= .21 && nuzzle.z >= 0);
      await capture('hug-'+id+'-04-nuzzle',nuzzle.clip);
    } finally {
      await ev(`(() => {
        const s=${scene}, a=${actor}, saved=${js(saved)};
        s.interruptEmbrace();
        Object.assign(a,{spriteSet:saved.sprites,rigBase:saved.base,height:saved.height,userPatUntil:0});
        s.state.keybinds={...s.state.keybinds,interact:saved.key};
        s.fixedUpdate=s.qaHugTick;
        s.syncShellState=s.qaHugSync;
        delete s.qaHugTick;
        delete s.qaHugSync;
      })()`);
      await placeActors('');
    }
  }
  await ev('void ('+w+'.retainedRoom='+scene+')');
  for (let i=0;i<20;i++) {
    await click('#world-workbench-btn',d);
    await check('document.querySelector("#world-dock").hidden','Warm workbench coverage');
    const frozen = await ev(scene+'.time');
    if (i===0) await delay(160);
    assert.equal(await ev(scene+'.time'),frozen,'Room clock stops while covered');
    await click('#theme-cover-button');
    await check('!document.querySelector("#world-dock").hidden && '+scene+'==='+w+'.retainedRoom',
      'Warm return keeps the room instance');
  }
  await placeActors('');
  const offer = (invitation) => ev('(()=>{const s='+scene+', a='+actor+';a.intimacy={id:"qa",name:"invite_offer",withPlayer:true,invitation:'+js(invitation)+',since:s.time,until:s.time+8};})()');
  const accept = () => act('interact');
  const playbackState = async () => {
    const response = await fetch(origin + '/api/music/state', { headers });
    assert.ok(response.ok);
    return response.json();
  };
  await fixture(); await offer('inviteMusic');
  await accept();
  await until(async () => (await playbackState()).playerState.playing, 'Accepting music starts playback');
  assert.equal(await ev(music+'.isOpen()'), false);
  await offer('inviteMusic'); await accept();
  assert.equal((await playbackState()).playerState.playing, true);
  console.log('Music invitation started playback and left it playing when accepted again');

  await placeActors('');
  await ev(viewport+'.focus()');
  await offer('inviteGames');
  await check(`${scene}.getActionTarget('interact')===${actor} && ${scene}.invitationFor(${actor})==='inviteGames'`,'Game invitation is selected');
  await accept();
  await check('!!'+d+'.querySelector(".rhythm-board")','Accepting game starts rhythm scene');
  assert.equal(await ev(d+'.querySelector("#minigames-panel").open'), false);
  assert.equal(await ev(d+'.querySelector(".rhythm-companion-name").textContent'), 'Inviting partner');
  assert.equal(await ev(d+'.querySelector(".rhythm-heading h1").textContent'), 'Sunlit Starport Home');
  await check(d+'.querySelector(".rhythm-layout")?.dataset.phase === "playing"','The invited rhythm round reaches live playback');
  await check('!!'+d+'.querySelector(".rhythm-stage .rhythm-idle")?.naturalWidth','The inviting companion’s portrait loaded');
  await capture('game-invitation');
  console.log('Official chart started directly with the inviting partner');
  assert.deepEqual(errors,[]);
});

test('Edge verifies the memory journal, canvas capture, animated stage and bilingual details',
  { skip: !existsSync(edge), timeout: 60000 }, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'starport-journal-edge-'));
    const hub = createHub({ dataDir: join(dir, 'data'), port: 0, mobilePort: 0,
      registry: { list: async () => [{ ...PROVIDERS.deepseek, installed: true }], resolve: () => ({}),
        probe: async () => ({ loggedIn: true }), record() {} } });
    t.after(() => hub.close());
    const fish = hub.workflows.createCompanion({ name: '小肥鱼', provider: 'deepseek' }, { id: 'default_deepseek' }).id;
    const now = new Date().toISOString();
    const otherItems = [
      { name: 'Claude', provider: 'claude', id: 'default_claude', item: 'Bookmark', action: 'bookmark',
        memory: 'bookmarkPage', title: 'Marked on This Page', quote: 'Shall we pick up from this line next time?' },
      { name: 'GPT', provider: 'codex', id: 'default_chatgpt', item: 'Sticky note', action: 'note',
        memory: 'keptNote', title: 'The Note She Kept', quote: "Don't get the wrong idea. I just don't like bent corners." },
      { name: 'Gemini', provider: 'antigravity', id: 'default_gemini', item: 'Paper plane', action: 'paperPlane',
        memory: 'planeReturns', title: 'Return Flight', quote: 'Runway one, ready for landing!' },
    ];
    for (const { name, provider, id } of otherItems) {
      hub.workflows.createCompanion({ name, provider }, { id });
      hub.intimacy.ensureTx(id, now);
      hub.store.db.prepare('UPDATE companion_bonds SET points=100,level=2 WHERE companion_id=?').run(id);
    }
    hub.intimacy.ensureTx(fish, now);
    hub.store.db.prepare('UPDATE companion_bonds SET points=2200,level=5 WHERE companion_id=?').run(fish);
    hub.store.db.prepare('INSERT INTO companion_bond_discoveries (companion_id,discovery_key,discovered_at) VALUES(?,?,?)')
      .run(fish, 'greet', now);
    const port = await hub.listen();
    assert.notEqual(port, 3210);
    const { call, evaluate, errors } = await browser(t, join(dir, 'browser'));
    t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 8 }));
    const originalResponse = await call('Page.addScriptToEvaluateOnNewDocument', { source:
      "localStorage.setItem('starport-language', 'zh');" });
    assert.ok(originalResponse.identifier);
    const origin = 'http://127.0.0.1:' + port;
    for (const companionId of [fish, ...otherItems.map(item => item.id)]) {
      const response = await fetch(origin + '/api/world/default-roster', { method: 'POST',
        headers: { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ companionId }) });
      assert.equal(response.status, 200);
    }
    await call('Page.navigate', { url: origin + '/world/?room=legacy-layout' });
    await until(() => evaluate('location.pathname === "/world/" && !new URL(location.href).searchParams.has("room")'), 'Old link opens Little Planet');
    const check = (expression, label) => until(() => evaluate(expression), label);
    await check('!!window.StarportI18n && !document.querySelector("#system-btn")?.disabled', 'Standalone world ready');
    const main = await readFile(new URL('../public/world/main.js', import.meta.url), 'utf8');
    const sceneModule = main.match(/from '\.\/(scenes\/living-room\.js[^']*)'/)?.[1];
    assert.ok(sceneModule);
    await evaluate(`(async () => {
      const { LivingRoomScene } = await import(${JSON.stringify('/world/' + sceneModule)});
      const render = LivingRoomScene.prototype.render;
      LivingRoomScene.prototype.render = function (...args) {
        window.__memoryScene = this;
        return render.apply(this, args);
      };
    })()`);
    await check('window.__memoryScene?.companions.some(a => a.resident.companionId === "default_deepseek")', 'Fish is rendered');
    await evaluate(`window.placePocketPair = id => {
      const scene = window.__memoryScene;
      scene.cancelInput();
      scene.player.gesture = null;
      scene.setAmbiance('quiet');
      scene.nextEnvironmentBubbleAt = Infinity;
      scene.entryGreetingUntil = 0;
      scene.companions.forEach((actor, index) => {
        const target = actor.resident.companionId === id;
        Object.assign(actor, { x: target ? 655 : 865 + 50 * index, y: 611, nextAction: Infinity,
          route: [], seat: null, pendingSeat: null, transition: null, reaction: null, userPatUntil: 0, intimacy: null });
        actor.mood.value = 'idle';
      });
      scene.restorePlayerPosition(580, 611);
      scene.player.facing = 1;
      scene.interactionHeading = { x: 1, y: 0 };
    }; placePocketPair('default_deepseek');`);
    const pocket = 'document.querySelector("#item-pocket")';
    await evaluate('document.querySelector("#world-first-entry-hint button").click()');
    const list = 'document.querySelector("#bond-guide .bond-memories")';
    await evaluate('document.querySelector("#bond-guide-btn").click()');
    for (const [id, item] of [[fish, '泡泡水'], ['default_claude', '书签'], ['default_chatgpt', '便签'], ['default_gemini', '纸飞机']]) {
      await evaluate(`document.querySelector(${JSON.stringify('[data-partner="' + id + '"]')}).click()`);
      const clue = `[...${list}.querySelectorAll(".bond-memory-clue")].find(details =>
        details.querySelector("p").textContent.endsWith(${JSON.stringify('对她使用' + item + '。')}))`;
      await check(`(${clue})?.querySelector("p").hidden === true`, item + ' has a collapsed clue in its owner’s journal');
      await evaluate(`(${clue}).querySelector("summary").click()`);
      await check(`(${clue}).open && (${clue}).querySelector("p").checkVisibility()`, item + ' shows its clue when expanded');
    }
    await evaluate('document.querySelector("#bond-guide").close(); placePocketPair("default_deepseek")');
    await check('!' + pocket + '.hidden', 'The pocket is available');
    await evaluate('document.querySelector("#toggle-pocket").click()');
    await evaluate('[...document.querySelectorAll("#pocket-tray button")].find(b => b.textContent === "泡泡水").click()');
    await check('document.querySelector("#use-item").textContent.includes("和小肥鱼吹泡泡")', 'The action names the target');
    await evaluate('document.querySelector("#use-item").click()');
    await check('window.__memoryScene.playShow?.id === "bubbles"', 'The real pocket button starts the bubble show');
    await until(() => hub.intimacy.summary(fish).discoveryDetails.bubbleQueue?.snapshot, 'The live bubble show stores its photo');
    await check('document.querySelector("#world-toast").textContent.includes("收录《泡泡排队》 · 羁绊 +20")',
      'The award appears after the server confirms collection');
    const bubble = hub.intimacy.summary(fish).discoveryDetails.bubbleQueue;
    assert.equal(bubble.quote, '老规矩，最大的归你。');
    assert.equal(bubble.variant, 'familiar');
    assert.equal(hub.intimacy.summary(fish).points, 2220);
    await evaluate(`(() => {
      const scene = window.__memoryScene;
      const actor = scene.companions.find(a => a.resident.companionId === 'default_deepseek');
      scene.setAmbiance('quiet');
      scene.restorePlayerPosition(actor.x + 82, actor.y);
      actor.mood.value = 'idle';
      actor.nextAction = Infinity;
      actor.route = [];
      scene.finishPat(actor);
    })()`);
    await until(() => hub.intimacy.summary(fish).discoveryDetails.tailWag?.snapshot, 'Interaction stores live WebP capture');
    await evaluate('document.querySelector("#bond-guide-btn").click()');
    await evaluate('document.querySelector(\'[data-partner="default_deepseek"]\').click()');
    await check(list + '?.querySelectorAll("button").length >= 3', 'New memory appears in the open journal');
    assert.match(await evaluate(list + '.textContent'), /在某个海边城市的雨夜里，和她听同一首歌。/);
    assert.doesNotMatch(await evaluate(list + '.textContent'), /准你碰一下角尖|只是顺手多泡的/);
    await evaluate(`${list}.querySelector('.bond-memory-album').open = true;
      ${list}.querySelector('.bond-memory-album').scrollIntoView()`);
    await check(list + '.querySelector(".bond-memory-album img")?.naturalWidth === 480', 'Snapshots load in the album');
    await evaluate(`[...${list}.querySelectorAll('button')].find(button => button.textContent === '泡泡排队').click()`);
    await check(list + '.querySelector(".bond-memory-stage")?.dataset.action === "bubbleQueue"', 'The new memory opens its own stage');
    await evaluate(list + '.querySelector(".bond-memory-stage").scrollIntoView({block:"center"})');
    await check(list + '.querySelector(".bond-memory-stage").dataset.stageState === "playing"', 'The bubble replay renders');
    assert.match(await evaluate(list + '.querySelector(".bond-memory-detail").textContent'), /老规矩，最大的归你。/);
    assert.equal(await evaluate(list + '.querySelector(".bond-memory-detail img")'), null);
    await evaluate(list + '.querySelector(".bond-memory-back").click()');
    await evaluate(`[...${list}.querySelectorAll('button')].find(button => button.textContent === '不再躲闪的尾尖').click()`);
    assert.equal(await evaluate(list + '.querySelector(".bond-memory-detail img")'), null);
    assert.equal(await evaluate(list + '.querySelector(".bond-memory-stage").dataset.action'), 'tailWag');
    const stage = list + '.querySelector(".bond-memory-stage")';
    await evaluate(stage + '.scrollIntoView({block:"center"})');
    const pixels = stage + '.querySelector("canvas").toDataURL()';
    await check(stage + '.dataset.stageState === "playing"', 'Live memory renders');
    const first = await evaluate(pixels);
    await until(async () => (await evaluate(pixels)) !== first, 'Live canvas changes pixels');
    assert.match(await evaluate(list + '.querySelector(".bond-memory-detail").textContent'), /尾巴自己动的哦.*首次收录奖励.*25/s);
    await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await check(stage + '.dataset.stageState === "reduced"', 'Reduced-motion keyframe renders');
    const still = await evaluate(pixels);
    assert.notEqual(still, first, 'The representative frame differs from the opening pose');
    await delay(160);
    assert.equal(await evaluate(pixels), still);
    await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await check(stage + '.dataset.stageState === "playing"', 'Motion resumes');
    await evaluate('window.__previousMemoryStage = '+stage);
    await evaluate('StarportI18n.setLanguage("en")');
    await check('!__previousMemoryStage.isConnected && __previousMemoryStage.dataset.stageState === "paused"',
      'Replacing the open guide disposes the previous renderer');
    await check(list + '?.querySelector("figcaption:last-child") && ' + list + '.textContent.includes("Memory reenactment")',
      'Open detail updates in English');
    assert.match(await evaluate(list + '.textContent'), /First-collection reward/);
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
    await check('document.querySelector("#bond-guide").open && !' + list + '.querySelector(".bond-memory-detail")', 'Escape returns to the journal');
    assert.match(await evaluate('document.activeElement.className'), /bond-memory-open/);
    await evaluate(`[...${list}.querySelectorAll('button')].find(button => button.textContent === 'First Greeting').click()`);
    assert.equal(await evaluate(list + '.querySelector(".bond-memory-detail img")'), null);
    assert.equal(await evaluate(list + '.querySelector(".bond-memory-stage").dataset.action'), 'greet');
    await evaluate('document.querySelector("#bond-guide").close()');
    for (const { name, id, item, action, memory, title, quote } of otherItems) {
      await evaluate(`placePocketPair(${JSON.stringify(id)})`);
      await check('!' + pocket + '.hidden', 'The pocket returns after closing the journal');
      await evaluate('document.querySelector("#toggle-pocket").click()');
      await evaluate(`[...document.querySelectorAll("#pocket-tray button")].find(b => b.textContent === ${JSON.stringify(item)}).click()`);
      await check(`document.querySelector("#use-item").textContent.includes(${JSON.stringify(name)})`, item + ' names the intended partner');
      await evaluate('document.querySelector("#use-item").click()');
      await check(`window.__memoryScene.playShow?.id === ${JSON.stringify(action)}`, item + ' starts its performance');
      await until(() => hub.intimacy.summary(id).discoveryDetails[memory]?.snapshot, item + ' records the live event');
      assert.equal(hub.intimacy.summary(id).points, 120);
      assert.equal(hub.intimacy.summary(id).discoveryDetails[memory].quote, quote);
      await evaluate('document.querySelector("#bond-guide-btn").click()');
      await evaluate(`document.querySelector(${JSON.stringify('[data-partner="' + id + '"]')}).click()`);
      await evaluate(`[...${list}.querySelectorAll('button')].find(button => button.textContent === ${JSON.stringify(title)}).click()`);
      await evaluate(stage + '.scrollIntoView({block:"center"})');
      await check(`${stage}.dataset.action === ${JSON.stringify(memory)} && ${stage}.dataset.stageState === "playing"`,
        item + ' plays its own replay');
      const start = await evaluate(pixels);
      await until(async () => (await evaluate(pixels)) !== start, item + ' animates the replay');
      assert.equal(hub.intimacy.summary(id).points, 120);
      await evaluate('document.querySelector("#bond-guide").close()');
    }
    const missing = await evaluate('performance.getEntriesByType("resource").filter(r => r.responseStatus >= 400).map(r => r.name)');
    assert.deepEqual(missing, []);
    assert.deepEqual(errors, []);
  });
