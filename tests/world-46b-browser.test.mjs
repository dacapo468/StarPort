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
    const data=await call('Runtime.evaluate',{expression,contextId,awaitPromise:true,returnByValue:true});
    if(data.exceptionDetails)throw Error(data.exceptionDetails.exception?.description||data.exceptionDetails.text);
    return data.result.value;
  };
  await call('Page.enable');await call('Runtime.enable');
  await call('Emulation.setDeviceMetricsOverride',{width:1440,height:1100,deviceScaleFactor:1,mobile:false});
  return {call,evaluate,errors,contexts};
}

test('Edge measures D reach from the rendered character bounds and presses the visible prompt',
  { skip: !existsSync(edge), timeout: 60000 }, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'starport-d-bounds-'));
    const hub = createHub({ dataDir: join(dir, 'data'), port: 0, mobilePort: 0 });
    t.after(() => hub.close());
    const port = await hub.listen();
    assert.notEqual(port, 3210);
    const { call, evaluate: ev, errors } = await browser(t, join(dir, 'edge'));
    t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 8 }));
    await call('Page.navigate', { url: 'http://127.0.0.1:' + port + '/world/assets/manifest.json' });
    await until(() => ev('location.pathname === "/world/assets/manifest.json"'), 'Isolated asset origin ready');
    const main = await readFile(new URL('../public/world/main.js', import.meta.url), 'utf8');
    const sceneModule = main.match(/from '\.\/(scenes\/living-room\.js[^']*)'/)[1];
    await ev(`(async () => {
      const { LivingRoomScene } = await import('/world/${sceneModule}');
      const { Camera } = await import('/world/engine/camera.js');
      const { DEFAULT_KEYBINDS } = await import('/world/keybinds.js');
      const { resetMovement } = await import('/world/engine/movement.js');
      const manifest = await (await fetch('/world/assets/manifest.json')).json();
      const assets = new Map();
      const ids = new Set(['living_room_floor_topdown', 'protagonist_idle', 'protagonist_sit', 'gpt_idle', 'gpt_sit']);
      const rig = manifest.rigs.protagonist_idle;
      for (const part of rig.parts) ids.add(part.assetId);
      const imageIds = new Map();
      await Promise.all(manifest.assets.filter(entry => ids.has(entry.id)).map(async entry => {
        const image = new Image();
        image.src = '/world/assets/' + (entry.webp || entry.file);
        await image.decode();
        imageIds.set(image, entry.id);
        assets.set(entry.id, { ...entry, image, mask: Uint8Array.of(255) });
      }));
      const canvas = document.createElement('canvas');
      canvas.width = 1376;
      canvas.height = 768;
      document.body.append(canvas);
      const ctx = canvas.getContext('2d'), camera = new Camera(1376, 768);
      camera.resize(canvas.width, canvas.height);
      const scene = new LivingRoomScene(), keys = new Set();
      scene.enter({ keys, canvas, camera, assets, motion: false, musicPlaying: () => false, interact() {},
        landmarkColors: () => ({ accent: '#fff', panel: '#000', ink: '#fff' }) });
      scene.syncShellState({ roomId: 'D', mode: 'roam', keybinds: DEFAULT_KEYBINDS,
        room2d: { version: 2, items: [] }, residents: [{ id: 'gpt', companionId: 'gpt' }], status: () => ({}) });
      scene.companionMood = () => 'idle';
      const player = scene.player, actor = scene.companions[0];
      const draw = ctx.drawImage.bind(ctx), fill = ctx.fillText.bind(ctx);
      let bottom, hints;
      ctx.drawImage = (image, ...args) => {
        const id = imageIds.get(image);
        const key = id?.startsWith('protagonist_') ? 'player' : id?.startsWith('gpt_') ? 'actor' : null;
        if (key) {
          const [x, y, width, height] = args;
          const m = ctx.getTransform();
          for (const cornerX of [x, x + width]) for (const cornerY of [y, y + height]) {
            bottom[key] = Math.max(bottom[key], m.b * cornerX + m.d * cornerY + m.f);
          }
        }
        return draw(image, ...args);
      };
      ctx.fillText = (label, ...args) => {
        if (label === '[D]' || label === '[S / D / F]') hints.push({ label, x: ctx.getTransform().e });
        return fill(label, ...args);
      };
      const render = (alpha = 1) => {
        bottom = { player: -Infinity, actor: -Infinity };
        hints = [];
        scene.render(ctx, alpha);
        return { ...bottom, hints, target: scene.getActionTarget('secondary')?.id ?? null };
      };
      const seat = x => ({ item: { kind: 'lounge-sofa', y: 570 },
        slot: { pose: 'sit', seat: { x, y: 570 }, exit: { x, y: 570 }, depthOffset: 1 } });
      const place = (playerSits, actorSits, jumping = false) => {
        scene.resetInteraction();
        actor.intimacy = actor.transition = null;
        player.facing = 1;
        scene.context.motion = jumping;
        scene.context.rigs = jumping ? new Map([[rig.baseAssetId, rig]]) : null;
        player.seat = playerSits ? seat(570) : null;
        actor.seat = actorSits ? seat(640) : null;
        resetMovement(player, { x: 570, y: 570 });
        resetMovement(actor, { x: 640, y: 570 });
        player.breathPhase = actor.breathPhase = 0;
        if (jumping) {
          player.y += 20;
          player.z = 32;
          player.recoveryOffset = { x: 0, y: 39 };
        }
      };
      window.addEventListener('keydown', event => {
        keys.add(event.code);
        scene.handleKeyDown(event);
      });
      window.addEventListener('keyup', event => keys.delete(event.code));
      window.dBounds = {
        boundaries(playerSits, actorSits, jumping) {
          const alpha = jumping ? .5 : 1;
          place(playerSits, actorSits, jumping);
          const initial = render(alpha);
          const baseline = actor.y + initial.player - initial.actor;
          const edge = Math.sqrt(125 ** 2 - 70 ** 2);
          return [-1, 1].flatMap(sign => [-.25, .25].map(delta => {
            scene.resetInteraction();
            resetMovement(actor, { x: 640, y: baseline + sign * (edge + delta) });
            const row = render(alpha);
            return { ...row, dy: row.actor - row.player, groundDy: actor.y - player.y };
          }));
        },
        prepare() { place(false, true); },
        align() {
          scene.stepPlayer(1/60);
          const first = render();
          resetMovement(player, { x: 570, y: player.y + first.actor - first.player });
          return render();
        },
        hit() { return { target: scene.teaseCombo?.target?.id, stage: scene.teaseCombo?.stage }; },
      };
    })()`);
    const report = [];
    for (const [label, flags] of [
      ['stand/stand', [false, false, false]], ['stand/sit', [false, true, false]],
      ['sit/stand', [true, false, false]], ['sit/sit', [true, true, false]],
      ['rig jump + recovery at alpha .5/sit', [false, true, true]],
    ]) {
      const samples = await ev('dBounds.boundaries(' + flags.join(',') + ')');
      assert.deepEqual(samples.map(row => row.target), ['gpt', null, 'gpt', null], label);
      assert.deepEqual(samples.map(row => row.hints.length), [1, 0, 1, 0], label);
      assert.ok(Math.abs(samples[0].dy + samples[2].dy) < .001, JSON.stringify(samples));
      assert.ok(Math.abs(samples[1].dy + samples[3].dy) < .001, JSON.stringify(samples));
      report.push({ label, screenDY: samples.map(row => +row.dy.toFixed(2)),
        groundDY: samples.map(row => +row.groundDy.toFixed(2)) });
    }
    for (const [code, windowsVirtualKeyCode] of [['ArrowUp', 38], ['ArrowDown', 40]]) {
      await ev('dBounds.prepare()');
      const arrow = { key: code, code, windowsVirtualKeyCode };
      await call('Input.dispatchKeyEvent', { type: 'keyDown', ...arrow });
      const side = await ev('dBounds.align()');
      await call('Input.dispatchKeyEvent', { type: 'keyUp', ...arrow });
      assert.ok(Math.abs(side.actor - side.player) < .001);
      assert.equal(side.hints.length, 1);
      assert.equal(side.hints[0].x, 640);
      for (const type of ['keyDown', 'keyUp']) {
        await call('Input.dispatchKeyEvent', { type, key: 'd', code: 'KeyD', windowsVirtualKeyCode: 68 });
      }
      assert.deepEqual(await ev('dBounds.hit()'), { target: 'gpt', stage: 1 });
      report.push({ key: code, screenDY: +(side.actor - side.player).toFixed(2), hint: side.hints[0].label, hit: 'gpt' });
    }
    assert.deepEqual(errors, []);
    t.diagnostic(JSON.stringify({ port, report }));
});

test('Edge sends light chat through the subtitle bar and resumes the scene after approval from another conversation',
  { skip: !existsSync(edge), timeout: 150000 }, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'starport-46b-browser-'));
    const screenshots = process.env.STARPORT_WORLD_SCREENSHOTS;
    const registry = { list: async () => [{ ...PROVIDERS.codex, installed: true }, { ...PROVIDERS.claude, installed: true }],
      resolve: () => ({ command: process.execPath, prefixArgs: [] }), probe: async () => ({ loggedIn: true }), record() {} };
    const answered = [];
    let finishDesk;
    const codex = async ({ emit, setControl, signal }) => {
      const work = Promise.withResolvers();
      finishDesk = work.resolve;
      signal?.addEventListener('abort', finishDesk, { once: true });
      setControl({ stop: finishDesk, answer: async (id, args) => {
        answered.push({ id, args });
        emit({ type: 'approval-resolved', id });
      } });
      emit({ type: 'approval', request: { id: 'cross-room-permission', provider: 'codex', kind: 'permission',
        params: { command: 'echo starport' } } });
      await work.promise;
      emit({ type: 'final-answer', text: 'Done.' });
    };
    const hub = createHub({ dataDir: join(dir, 'data'), port: 0, mobilePort: 0, registry, implementations: { codex } });
    t.after(() => hub.close());
    const project = hub.store.workbench.create({ name: 'Light chat test', workspace: dir });
    const chat = hub.store.newChat({ project_id: project.id, project_bound: 1, world_visible: 1, title: 'Light chat test', workspace: dir, provider: 'codex' });
    const worker = hub.workflows.createCompanion({ name: '小雨', provider: 'codex', gearVersion: 2, gears: [
      { id: 'work', name: '工作档', provider: 'codex', model: 'gpt-5.5', effort: '' },
      { id: 'quick', name: '轻量档', provider: 'claude', model: 'haiku', effort: '' },
    ] }, { id: 'test_worker' }).id;
    const port = await hub.listen();
    const origin = 'http://127.0.0.1:' + port;
    const headers = { 'X-Hub-Token': hub.token, 'content-type': 'application/json', Origin: origin };
    const fish = hub.workflows.createCompanion({ name: 'DeepSeek', provider: 'deepseek' }, { id: 'default_deepseek' }).id;
    for (const companionId of [worker, fish]) {
      const member = await fetch(origin + '/api/world/default-roster',
        { method: 'POST', headers, body: JSON.stringify({ companionId }) });
      assert.ok(member.ok, await member.text());
    }
    const portrait = await readFile(new URL('../public/world/assets/gpt_idle.png', import.meta.url));
    const image = await fetch(origin + '/api/world/portrait', { method: 'POST', headers,
      body: JSON.stringify({ companionId: worker, name: 'light-chat.png', data: 'data:image/png;base64,' + portrait.toString('base64') }) });
    assert.ok(image.ok, await image.text());
    const { evaluate: ev, call, errors, contexts } = await browser(t, join(dir, 'browser'));
    t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 8 }));
    const js = JSON.stringify;
    const frame = 'document.querySelector("#world-frame")';
    const d = frame + '.contentDocument';
    const w = frame + '.contentWindow';
    const scene = w + '.__acceptScene';
    const form = d + '.querySelector("#world-light-chat")';
    const check = (expr, label) => until(() => ev(expr), label);
    const press = async (key, code) => {
      const windowsVirtualKeyCode = { Enter: 13, Escape: 27, Tab: 9, s: 83 }[key];
      for (const type of ['keyDown', 'keyUp']) {
        await call('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode });
      }
    };
    const capture = async name => {
      if (!screenshots) return;
      const { data } = await call('Page.captureScreenshot', { format: 'png', fromSurface: true });
      await writeFile(join(screenshots, name + '.png'), Buffer.from(data, 'base64'));
    };
    console.log('isolated hub port', port);
    await call('Network.enable');
    await call('Network.setBlockedURLs', { urls: ['*/api/desktop/fullscreen'] });
    await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await call('Page.addScriptToEvaluateOnNewDocument', { source: 'localStorage.setItem("starport-language", "zh")' });
    await call('Page.navigate', { url: origin });
    await check('typeof openChat==="function" && state.chats.length', 'Desktop ready');
    await ev('openChat(' + js(chat.id) + ')');
    await ev('document.querySelector("#theme-cover-button").click()');
    await check('!document.querySelector("#world-dock").hidden && !' + d + '?.querySelector("#system-btn")?.disabled && ' + w + '.location.pathname==="/world/"', 'World ready');
    const { frameTree } = await call('Page.getFrameTree');
    const id = frameTree.childFrames.find(row => new URL(row.frame.url).pathname === '/world/').frame.id;
    await until(() => contexts.has(id), 'Default frame context exists');
    const entryUrl = d + '?.querySelector(\'script[src*="main.js"]\')?.src';
    await check(entryUrl, 'World entry script is present');
    const worldEntry = new URL(await ev(entryUrl));
    assert.ok(/^[0-9a-f]{16}$/.test(worldEntry.searchParams.get('v')), 'The spatial-interaction entry has a fresh cache version');
    const main = await readFile(new URL('../public/world/main.js', import.meta.url), 'utf8');
    assert.match(main, /from '\.\/shell\/light-chat\.js'/);
    const sceneModule = main.match(/from '\.\/(scenes\/living-room\.js[^']*)'/)?.[1];
    await ev(`(async () => {
      const { LivingRoomScene } = await import(${js('/world/' + sceneModule)});
      const render = LivingRoomScene.prototype.render;
      LivingRoomScene.prototype.render = function (...args) {
        window.__acceptScene = this;
        const show = this.lightChatShow;
        if (show?.name === 'bull_charge' && show.phase === 'brake') {
          // Braking lasts 240 ms and can finish between host-side DevTools polls.
          this.__acceptBullBrake ??= { y: show.actor.y, locked: this.lightChatLocksPlayer() };
        }
        return render.apply(this, args);
      };
      const request = window.fetch.bind(window);
      window.chatRequests = [];
      window.fetch = (input, options) => {
        if (input !== '/api/world/light-chat') return request(input, options);
        window.chatRequests.push(JSON.parse(options.body));
        if (window.chatAction === 'offline') return Promise.reject(new TypeError('Network unavailable'));
        if (window.chatOffline) return Promise.reject(new TypeError('offline fixture'));
        if (!window.chatAction) return request(input, options);
        return Promise.resolve(new Response(JSON.stringify({ text: '听见啦，来陪你玩。', action: window.chatAction })));
      };
    })()`, contexts.get(id));
    await check(scene + '?.companions.some(a=>a.resident.companionId===' + js(worker) + ')', 'Companion loaded');
    await capture('planet-entry-companions');
    await ev(d + '.querySelector("#bond-guide-btn").click()');
    await check(d + '.querySelector("#bond-guide").open', 'Bond guide opens');
    await capture('planet-bond-guide');
    await ev(d + '.querySelector("#bond-guide").close()');
    await ev(d + '.querySelector("#build-btn").click()');
    await check('!' + d + '.querySelector("#layout-toolbar").hidden', 'Build toolbar opens');
    await capture('planet-build');
    await ev(d + '.querySelector("#finish-build-btn").click()');
    await check(d + '.querySelector("#layout-toolbar").hidden', 'Build finishes');
    const canvas = d + '.querySelector("#world-canvas")';
    const escMenu = d + '.querySelector("#esc-menu")';
    const escSelect = d + '.querySelector("#world-esc-action")';
    const resumeView = d + '.querySelector("#viewport-wrap").focus()';
    await ev(d+'.querySelector("#world-first-entry-hint button").click(); '+resumeView);
    const tray=d+'.querySelector("#pocket-tray")';
    await press('r','KeyR');
    await check('!'+tray+'.hidden','R opens the pocket');
    await press('Escape','Escape');
    await check(tray+'.hidden && '+escMenu+'.hidden','Escape dismisses the pocket first');
    await press('r','KeyR');await press('ArrowRight','ArrowRight');await press('Enter','Enter');
    const savedItem = w+'.localStorage.getItem("starport-world-pocket-item")';
    const bubbleChoice = tray+'.children[1]';
    await check(tray+'.hidden && '+savedItem+'==="bubbles" && '+bubbleChoice+'.getAttribute("aria-pressed")==="true"',
      'R, Right, Enter selects bubble solution and stores the choice');
    const useItem = d+'.querySelector("#use-item")';
    await ev(w+'.StarportI18n.setLanguage("en")');
    await check(bubbleChoice+'.querySelector("span").textContent==="Bubble solution" && !!'+bubbleChoice+'.querySelector("svg path").getAttribute("d")',
      'The selected item has its English label and icon');
    await ev(w+'.StarportI18n.setLanguage("zh")');
    await check(bubbleChoice+'.querySelector("span").textContent==="泡泡水" && '+savedItem+'==="bubbles"',
      'Returning to Chinese preserves the saved selection');
    await press('r','KeyR');
    await check(d+'.activeElement==='+bubbleChoice, 'Reopening focuses the saved item');
    await press('ArrowLeft','ArrowLeft');await press('Enter','Enter');
    await check(tray+'.hidden && '+savedItem+'==="onigiri"', 'Left and Enter switch back to the rice ball');
    await ev(useItem+'.addEventListener("click",()=>{window.__useClicks=(window.__useClicks||0)+1}); '+useItem+'.focus(); '+useItem+'.click()');
    await check(d+'.activeElement==='+d+'.querySelector("#viewport-wrap")','Clicking use restores viewport focus');
    await press(' ','Space');
    assert.equal(await ev('window.__useClicks'),1,'Space does not activate the item button twice');
    const setEsc = value => ev(`(() => {
      const input = ${escSelect}; input.value = ${js(value)}; input.onchange();
    })()`);
    await check(d + '.querySelector("#world-workbench-btn").title.includes("Esc")', 'The chat bubble advertises the default shortcut');
    await ev('window.__warmWorld = ' + w + '; ' + resumeView);
    await press('Escape', 'Escape');
    await check('document.querySelector("#world-dock").hidden && ' + canvas + '.width===0 && ' + canvas + '.height===0',
      'Default Esc suspends the room and releases the canvas buffer');
    await ev('document.querySelector("#theme-cover-button").click()');
    await check('window.__warmWorld===' + w + ' && ' + canvas + '.width>0', 'Returning restores the same room and its canvas');
    await check(d + '.querySelector(\'[data-place="full"]\').getAttribute("aria-pressed")==="true"', 'Full-width mode is selected');
    await ev('Object.defineProperty(document,"fullscreenElement",{configurable:true,value:document.documentElement}); window.dispatchEvent(new Event("starport-desktop-fullscreen"));');
    await check(d + '.querySelector("#toggle-fullscreen-btn").getAttribute("aria-pressed")==="true" && ' + d +
      '.querySelector("#toggle-fullscreen-btn").textContent==="退出全屏"', 'Fullscreen control shows the current state');
    await ev('delete document.fullscreenElement; document.dispatchEvent(new Event("fullscreenchange"));');
    await check(d + '.querySelector("#toggle-fullscreen-btn").textContent==="进入全屏"', 'Browser fullscreen change restores the enter label');
    await setEsc('menu');
    await ev(resumeView);
    await press('Escape', 'Escape');
    await check('!' + escMenu + '.hidden && ' + d + '.querySelector("#system-btn").title.includes("Esc") && !' +
      d + '.querySelector("#world-workbench-btn").title.includes("Esc")', 'Settings mode links the shortcut to the gear');
    await ev(`(() => {
      const slider = ${d}.querySelector('#audio-voice-volume'); slider.value = '.43'; slider.oninput();
    })()`);
    await check(d + '.querySelector("#audio-voice-volume-value").value==="43%" && localStorage.getItem("starport-world-audio-voice")==="0.43"',
      'Dragging a mixer control updates its readout and saves the channel');
    await ev(`(() => {
      const slider = ${d}.querySelector('#audio-voice-volume'); slider.value = '.85'; slider.oninput();
    })()`);
    await press('Escape', 'Escape');
    await check(escMenu + '.hidden && !document.querySelector("#world-dock").hidden', 'Esc closes the top layer before leaving');
    await setEsc('exit');
    await ev(d + '.querySelector("#system-btn").click(); ' + d + '.querySelector("#immerse-btn").click()');
    await check('StarportWorldDock.immersive && ' + escMenu + '.hidden', 'Immersive mode enters');
    await press('Escape', 'Escape');
    await check('!' + escMenu + '.hidden && StarportWorldDock.immersive && ' + d + '.querySelector("#immersive-desc").textContent.includes(" W ")',
      'Immersive mode opens settings even with Esc set to exit and displays the furniture key');
    await ev(d + '.querySelector("#immerse-btn").click()');
    await check('!StarportWorldDock.immersive && window.__warmWorld===' + w + ' && !' + escMenu +
      '.hidden && !' + d + '.querySelector("#world-confirm-dialog").open', 'Direct unlock keeps the room and settings open without confirmation');
    await press('Escape', 'Escape');
    await check(escMenu + '.hidden', 'Esc closes settings after direct unlock');
    await setEsc('suspend');
    await ev('delete window.__warmWorld; ' + resumeView);
    const place = () => ev(`(()=>{
      const s=${scene}; const a=s.companions.find(row=>row.resident.companionId===${js(worker)});
      const others=s.companions.filter(row=>row!==a).map((row,index)=>[row,970+index*40,604]);
      for (const [row,x,y] of [[s.player,650,665],[a,596,665],...others]) {
        s.releaseSeat(row);
        Object.assign(row,{x,y,route:[],walkGoal:null,nextAction:Infinity,dash:null,z:0});
        Object.assign(row.previous,{x,y,z:0});
      }
      a.mood.value = 'idle';
      s.resetInteraction();
      s.interactionHeading = { x: -1, y: 0 };
    })()`);
    await place();
    await ev('document.body.tabIndex=-1; document.body.focus()');
    await press('s', 'KeyS');
    await check('!' + form + '.hidden && ' + d + '.activeElement.name==="text"', 'Host S opens and focuses the bar');
    await call('Input.imeSetComposition', { text: 'ni hao', selectionStart: 0, selectionEnd: 6 });
    await ev(`${form}.elements.text.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',isComposing:true,bubbles:true}))`);
    await ev(`${form}.requestSubmit()`);
    assert.equal(await ev(w + '.chatRequests.length'), 0);
    await call('Input.insertText', { text: '你好，小雨' });
    await delay(90);
    assert.equal(await ev(form + '.elements.text.value'), '你好，小雨');
    await capture('01-subtitle-ime');
    await press('Tab', 'Tab');
    assert.equal(await ev(d + '.querySelector("#room-tab-menu") === null'), true);
    assert.equal(await ev(d + '.activeElement.hasAttribute("data-chat-toggle")'), true);
    await press('Enter', 'Enter');
    await check('!' + form + '.querySelector("[data-chat-config]").hidden', 'Quick configuration opens');
    await ev(`(() => { const s=${form}.querySelector('select'); s.value='quick'; s.dispatchEvent(new Event('change',{bubbles:true})); })()`);
    await until(() => hub.workflows.companion(worker).worldChatProfileId === 'quick', 'Quick profile saved');
    await capture('02-chat-profile');
    await press('Escape', 'Escape');
    await check(form + '.hidden && !document.querySelector("#world-dock").hidden', 'Escape closes only the chat bar');
    assert.equal(await ev(w + '.chatRequests.length'), 0);

    const actions = ['slap_launch', 'bonk_flatten', 'tackle_pin', 'drag_to_pc', 'flying_hug', 'go_to_sofa',
      'spin_celebrate', 'chase_bonk', 'sulking_turn', 'nod_react'];
    for (const [i, action] of actions.entries()) {
      await place();
      await ev(w + '.chatAction=' + js(action));
      await press('s', 'KeyS');
      await check('!' + form + '.hidden', 'Bar opens for ' + action);
      await call('Input.insertText', { text: '来玩吧' });
      await press('Enter', 'Enter');
      if (action === 'flying_hug') {
        await check(scene + '.companions.some(a=>a.intimacy?.name==="tietie")', 'Chat starts the paired nuzzle');
        await capture('paired-nuzzle');
        await check('!'+scene+'.companions.some(a=>a.intimacy?.name==="tietie")','Nuzzle releases both partners');
        continue;
      }
      await check(form + '.hidden && ' + scene + '.lightChatShow?.phase===' + js(action === 'go_to_sofa' ? 'travel' : 'impact') +
        ' && ' + scene + '.lightChatShow?.name===' + js(action), 'Canvas action for ' + action);
      if (action === 'go_to_sofa') {
        assert.equal(await ev(scene + '.lightChatLocksPlayer()'), false);
        await check(scene + '.sofaWait?.slot && ' + scene + '.sofaWait.actor.seat?.item.kind==="lounge-sofa"', 'Solo companion reaches the sofa');
        assert.equal(await ev(scene + '.player.seat'), null);
      }
      await delay(130);
      await capture(String(i + 3).padStart(2, '0') + '-' + action);
      await check('!' + scene + '.lightChatShow', 'Control released after ' + action);
    }
    const packets = await ev(w + '.chatRequests');
    assert.equal(packets.length, actions.length);
    assert.ok(packets.every(packet => !Object.hasOwn(packet, 'roomId') && packet.clientSessionId === packets[0].clientSessionId && packet.roleId === worker &&
      packet.text === '来玩吧' && packet.weather && packet.timeOfDay));
    await ev(w + '.chatAction=null');
    await place();
    await press('s', 'KeyS');
    await check('!' + form + '.hidden', 'Open real light chat for the sofa phrase');
    await call('Input.insertText', { text: '陪我去沙发坐' });
    await press('Enter', 'Enter');
    try {
      await check(scene + '.lightChatShow?.name==="go_to_sofa" && ' + scene + '.lightChatShow.phase==="travel" && ' +
        scene + '.lightChatShow.actor.moveBlend>.05', 'Companion runs independently');
    } catch (error) {
      const state = await ev(`(() => {const s=${scene};return {request:${w}.chatRequests.at(-1), show:s.lightChatShow?.name, phase:s.lightChatShow?.phase, age:s.lightChatShow?.age, time:s.time,
        focused:document.hasFocus(), hidden:document.hidden,
        wait:s.sofaWait?.actor.id, form:${form}.hidden, player:s.player.lightChatBubble?.text, actors:s.companions.map(a=>
        [a.id, a.lightChatBubble?.text, a.resident.companionId, a.mood?.value, a.activity.type, a.seat?.item.kind])};})()`);
      throw new Error('Sofa request state: ' + JSON.stringify({ state, errors }), { cause: error });
    }
    assert.equal(await ev(scene + '.lightChatLocksPlayer()'), false);
    assert.match(await ev(scene + '.lightChatShow.actor.lightChatBubble.text'), /^好呀好呀/);
    await capture('train-05-sofa-run');
    await check(scene + '.sofaWait?.slot && !' + scene + '.player.seat', 'Companion waits on the sofa and highlights one seat');
    await capture('train-06-sofa-wait');
    await ev(scene + '.sofaWait=null');
    // Load the real sprite sheets for the test-only roster before staging it.
    await ev(`(async () => {
      const s = window.__acceptScene;
      const { loadAssetImage } = await import('/world/engine/asset-images.js');
      const { maskEdgeFor, sampleAlphaMask } = await import('/world/engine/alpha-mask.js');
      const manifest = await (await fetch('/world/assets/manifest.json')).json();
      const assets = manifest.assets.filter(entry => /^(claude|gemini)_idle(?:_part_.*)?$/.test(entry.id));
      await Promise.all(assets.map(async entry => {
        const image = await loadAssetImage(entry, AbortSignal.timeout(8000));
        const mask = sampleAlphaMask(image, entry.width, entry.height, maskEdgeFor(entry));
        s.context.assets.set(entry.id, { ...entry, image, ...mask });
      }));
    })()`, contexts.get(id));
    await ev(`(() => {
      const s = ${scene};
      ${w}.__trainBaseState = s.state;
      s.syncShellState({ ...s.state, residents: [...s.state.residents,
        { id: 'train-claude', builtinKey: 'claude', name: 'Claude', provider: 'claude' },
        { id: 'train-gemini', builtinKey: 'gemini', name: 'Gemini', provider: 'gemini' },
        { id: 'train-target', builtinKey: 'deepseek', name: '小肥鱼', provider: 'deepseek',
          bondPack: { personality: 'gentle' } },
      ] });
      s.sofaWait = null;
      s.player.lightChatBubble = null;
      s.effects.effects = [];
      s.cancelInput();
      const custom = s.companions.find(a => a.resident.companionId === ${js(worker)});
      const claude = s.companions.find(a => a.id === 'train-claude');
      const gemini = s.companions.find(a => a.id === 'train-gemini');
      const target = s.companions.find(a => a.id === 'train-target');
      const extras = s.companions.filter(a => ![custom, claude, gemini, target].includes(a));
      for (const [row,x,y] of [[s.player,704,660],[custom,756,670],[claude,803,680],[gemini,850,690],[target,495,660],
        ...extras.map((row,i)=>[row,1010+i*40,625])]) {
        s.releaseSeat(row);
        Object.assign(row,{x,y,route:[],walkGoal:null,nextAction:Infinity,dash:null,z:0,vz:0,vx:0,vy:0});
        Object.assign(row.previous,{x,y,z:0});
        row.lightChatBubble = row.reaction = null;
        if (row.mood) row.mood.value = 'idle';
      }
      s.resetInteraction();
      for (const a of [custom,claude,gemini]) for (let i=0;i<3;i++) s.tease(a,'tease');
      for (const a of s.companions) a.reaction = null;
      s.effects.effects = [];
      s.player.gesture = null;
      s.context.keys.add('ArrowLeft');
    })()`);
    await check(scene + '.player.x < 585 && ' + scene + '.handTrain.members.length===3', 'Train walks under player input');
    await ev(scene + '.context.keys.delete("ArrowLeft")');
    const trainRigs = scene + '.renderedSprites.filter(row => /^train-(claude|gemini)$/.test(row.entity.original.id))';
    await check(trainRigs + '.filter(row => row.transform.layers && row.entity.bonePose?.joints).length===2',
      'Both built-in companions render the hand-holding joints');
    await capture('train-01-following');
    await ev(`(() => {const s=${scene}; const target=s.companions.find(a=>a.id==='train-target');
      target.mood.value='pensive'; s.resetInteraction(); s.interactionHeading={x:-1,y:0};
      s.handleKeyDown({code:'KeyD'}); s.handleKeyDown({code:'KeyD'}); })()`);
    await check(scene + '.teaseCombo?.stage===2 && ' + scene + '.handTrain.members.every(a=>a.bondGesture?.name==="boo")',
      'D2 frightens one target and all three train gestures play');
    await check(trainRigs + '.filter(row => row.transform.layers && row.entity.gesture?.name==="boo" && ' +
      'row.entity.gesture.amount>.8).length===2', 'Both built-in companions lift their arms with the same boo gesture');
    await capture('train-02-synchronized-boo');
    await ev(`(() => { const s=${scene}, saved=s.context.autonomousRandom;
      s.context.autonomousRandom=channel=>channel==='retaliation'?0:(saved?.(channel) ?? .5);
      try { s.handleKeyDown({code:"KeyD"}); } finally { s.context.autonomousRandom=saved; }
    })()`);
    await check(scene + '.lightChatShow?.phase==="charge" && ' + scene + '.lightChatShow.victims?.size===3',
      'Bull charge carries all three companions');
    await capture('train-03-bull-charge');
    await check(scene + '.lightChatShow?.phase==="dizzy" && ' + scene + '.lightChatShow.falls.size>=5',
      'The entire group falls and sees stars');
    await delay(380);
    await capture('train-04-fallen-stars');
    await check('!' + scene + '.lightChatShow && !' + scene + '.handTrain.members.length', 'The train scatters after the fall');
    await ev(scene + '.syncShellState(' + w + '.__trainBaseState)');

    await ev(w + '.chatAction=null');
    await place();
    await press('s', 'KeyS');
    await check('!' + form + '.hidden', 'Bar reopens for actual route');
    await call('Input.insertText', { text: '你好，小雨' });
    await press('Enter', 'Enter');
    await check(scene + '.companions.some(a=>a.lightChatBubble?.text && a.lightChatBubble.text!=="听见啦，来陪你玩。")', 'Actual endpoint returns a local reply');
    await capture('13-local-reply');
    await check('!' + scene + '.lightChatShow', 'Prior local reaction releases control');
    await ev(w + '.chatOffline=true');
    await place();
    await press('s', 'KeyS');
    await check('!' + form + '.hidden', 'Bar opens while offline');
    await call('Input.insertText', { text: '抱抱' });
    await press('Enter', 'Enter');
    await check(scene + '.companions.some(a=>a.intimacy?.name==="tietie")', 'Offline browser uses the same warm hug cue');
    await capture('15-offline-hug');
    await check('!' + scene + '.companions.some(a=>a.intimacy?.name==="tietie")', 'Offline animation releases control');
    await ev(w + '.chatOffline=false');
    assert.equal(hub.store.chat(chat.id).title, 'Light chat test');
    await ev('StarportWorldDock.toggle()');
    await check('!!StarportWorkflows.companion(' + js(worker) + ') && !StarportWorldDock.isEmbedVisible()', 'Workbench resumed');
    await ev('StarportAgentsRoom.openCompanionConfig(StarportWorkflows.companion(' + js(worker) + '),{initialTab:"gears"})');
    const settings = 'document.querySelector("#companion-settings-gears")';
    const profile = settings + '.querySelector("[data-world-chat-profile]")';
    await check(profile + '?.value==="quick"', 'Role settings receives the in-world profile');
    await ev(profile + '.value="work"');
    await ev('document.querySelector("#agent-desk-dialog button[type=submit]").click()');
    await until(() => hub.workflows.companion(worker).worldChatProfileId === 'work', 'Profile changed by character settings');
    await check('!document.querySelector("#agent-desk-dialog").open', 'Character settings closes after save');
    await ev('StarportWorldDock.toggle()');
    await check('StarportWorldDock.isEmbedVisible() && ' + scene + '.companions.some(a=>a.resident.worldChatProfileId==="work")', 'In-world settings receives the saved profile');
    await place();
    await press('s', 'KeyS');
    await check('!' + form + '.hidden', 'Light chat opens on return');
    await press('Tab', 'Tab');
    await press('Enter', 'Enter');
    await check(form + '.querySelector("select")?.value==="work"', 'Quick UI shows updated profile');
    await capture('14-synced-profile');
    await call('Emulation.setDeviceMetricsOverride', { width: 540, height: 740, deviceScaleFactor: 1, mobile: false });
    await check(form + '.getBoundingClientRect().width > 100 && ' + form + '.getBoundingClientRect().right <= ' + w + '.innerWidth',
      'Subtitle remains inside a narrow viewport');
    await check('document.querySelector("#toast").hidden',
      'Workbench save feedback has faded');
    await capture('15-subtitle-narrow');
    await press('Escape', 'Escape');
    await place();
    await ev(w + '.chatAction="offline"');
    await press('s', 'KeyS');
    await check('!' + form + '.hidden', 'Bar opens while the chat endpoint is offline');
    await call('Input.insertText', { text: '晚安' });
    await press('Enter', 'Enter');
    await check(form + '.hidden && ' + scene + '.companions.some(a=>a.lightChatBubble?.text.startsWith("晚安"))',
      'Network failure uses a local spoken reply');
    await check('!' + scene + '.lightChatShow', 'Offline nod completes');

    await place();
    await press('s', 'KeyS');
    await check('!' + form + '.hidden', 'Open light chat before adding the partition');
    await ev(`(() => {
      const s = ${scene};
      const a = s.companions.find(row => row.resident.companionId === ${js(worker)});
      a.x = a.previous.x = 500;
      ${w}.beforeChaseBoxes = s.boxes;
      s.boxes = [...s.boxes, { left: 550, right: 600, top: 0, bottom: 900 }];
      s.interactionHeading = { x: -1, y: 0 };
      ${w}.chatAction = 'chase_bonk';
    })()`);
    await call('Input.insertText', { text: '快来追我' });
    await press('Enter', 'Enter');
    await check(scene + '.lightChatShow?.name==="chase_bonk"', 'Chase starts');
    await check('!' + scene + '.lightChatShow', 'Missed chase returns directly to idle');
    const beforeDodge = await ev(scene + '.player.x');
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
    await delay(175);
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
    assert.ok(await ev(scene + '.player.x') > beforeDodge + 10, 'Player moves during the miss reaction');
    await capture('17-chase-miss');
    await check('!' + scene + '.lightChatShow', 'The miss reaction clears');
    await ev(scene + '.boxes=' + w + '.beforeChaseBoxes');

    const parent = hub.store.newChat({ title: '远处的审批', workspace: dir, provider: 'codex' });
    const desk = hub.store.newChat({ title: '[工位] 隔壁任务', workspace: dir, provider: 'codex',
      options: { codex: { model: 'gpt-5.5' }, desk: { parentChatId: parent.id, companionId: worker } } });
    await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false });
    const livingRoom = await readFile(new URL('../public/world/scenes/living-room.js', import.meta.url), 'utf8');
    const showModule = livingRoom.match(/from '\.\.\/(engine\/light-chat-show\.js[^']*)'/)?.[1];
    const startCharge = async ({ rig = false, open = false, bystander = false, edge = false } = {}) => {
      await place();
      const started = await ev(`(async () => {
        const { startLightChatShow } = await import(${js('/world/' + showModule)});
        const s = ${scene};
        const standee = s.companions.find(row => row.resident.companionId === ${js(worker)});
        const actor = ${rig} ? s.companions.find(row => row !== standee && s.rigFor(row)) : standee;
        if (!actor) return false;
        const other = actor === standee ? s.companions.find(row => row !== actor && s.rigFor(row)) : standee;
        if (${bystander} && !other) return false;
        const dir = ${rig} ? -1 : 1;
        let x = 680;
        if (${bystander} || ${open}) x = ${rig} ? 955 : ${bystander} ? 535 : 430;
        if (${edge}) x = ${rig} ? 230 : 1120;
        const y = ${open} || ${bystander} || ${edge} ? 555 : 665;
        const positions = [[actor, x, y], [s.player, x + 70 * dir, y], ...s.companions.filter(row => row !== actor)
          .map((row, index) => row === other && ${bystander} ? [row, x + 203 * dir, y] : [row, (${open} ? 1090 : 950) + index * 48, 515])];
        for (const [row, x, y] of positions) {
          Object.assign(row, { x, y, route: [], walkGoal: null });
          Object.assign(row.previous, { x, y });
        }
        actor.reaction = actor.lightChatBubble = null;
        s.player.facing = -1;
        s.player.dashCooldown = 0;
        s.__acceptBullBrake = null;
        ${d}.querySelector("#viewport-wrap").focus();
        return startLightChatShow(s, actor, 'bull_charge', { retaliation: true });
      })()`);
      assert.equal(started, true);
    };
    await startCharge();
    assert.equal(await ev(scene + '.lightChatLocksPlayer()'), false, 'Bull windup leaves movement free');
    await delay(180);
    await capture('18-bull-windup');
    await check(scene + '.lightChatShow?.phase === "charge" && ' + scene + '.lightChatLocksPlayer()',
      'An eligible player staying in the bull line enters the locked paired run');
    await capture('19-bull-contact');
    await press('Shift', 'ShiftLeft');
    assert.equal(await ev(scene + '.lightChatLocksPlayer()'), true, 'Shift cannot break the paired run');
    assert.equal(await ev('!!' + scene + '.player.dash || !!' + scene + '.player.dashRequested'), false);
    await check(scene + '.lightChatShow?.phase === "dizzy"', 'The paired run ends in a dizzy fall');
    assert.equal(await ev(`${scene}.effects.effects.some(fx=>fx.text==='♥')`), false);
    assert.equal(await ev(`!!${scene}.player.seat || !!${scene}.lightChatShow.actor.seat`), false);
    await delay(350);
    await capture('20-bull-dizzy');
    await check('!' + scene + '.lightChatShow', 'The hit releases both actors');

    await startCharge({ open: true });
    assert.equal(await ev(`(() => {
      const s = ${scene};
      const lead = s.companions.find(row => row !== s.lightChatShow.actor && s.rigFor(row));
      s.player.y = s.player.previous.y = 607;
      Object.assign(lead, { x: 480, y: 555, route: [], walkGoal: null });
      Object.assign(lead.previous, { x: lead.x, y: lead.y });
      return s.handTrain.join(lead, 0);
    })()`), true);
    await check(`${scene}.lightChatShow?.phase === 'charge' && ${scene}.lightChatShow.trainHit &&
      ${scene}.lightChatShow.chargeLead !== ${scene}.player && ${scene}.lightChatLocksPlayer() &&
      !!${scene}.lightChatShow.fear`, 'The bull hits the train before the sidestepping navigator');
    await capture('bull-train-contact');
    await check(`${scene}.lightChatShow?.phase === 'dizzy' &&
      ${scene}.lightChatShow.falls.size === 3 && ${scene}.lightChatShow.falls.get(${scene}.player).stars`,
      'The bull, hit car and sidestepping navigator all see stars');
    await capture('bull-train-dizzy');
    await check(`!${scene}.lightChatShow && ${scene}.handTrain.members.length === 0`,
      'The train releases after the shared fall');

    const sideDash = async () => {
      for (const type of ['keyDown', 'keyUp']) {
        await call('Input.dispatchKeyEvent', { type, key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 });
      }
    };
    await startCharge({ open: true });
    await sideDash();
    await check('Math.abs(' + scene + '.player.y - 555) > 50 && Math.abs(' + scene + '.player.x - 500) < 5',
      'Shift alone dashes sideways despite the player facing the bull');
    await check(scene + '.__acceptBullBrake?.locked === false', 'The bull brakes without catching the player');
    if (screenshots) await check(scene + '.lightChatShow?.phase === "brake"', 'Braking is visible for the screenshot');
    await capture('21-bull-brake');
    await check(scene + '.lightChatShow?.phase === "stare" && !' + scene + '.lightChatLocksPlayer()',
      'An evaded bull run stops in a stare and the player remains free');
    assert.ok(await ev(scene + '.lightChatShow.actor.x - 430') > 400);
    assert.equal(await ev(scene + '.lightChatShow.fear ?? null'), null);
    assert.equal(await ev(`${scene}.effects.effects.some(fx=>fx.text==='♥' || fx.orbit)`), false);
    await capture('22-bull-stare');
    await check('!' + scene + '.lightChatShow', 'The missed bull rush releases the companion');

    await startCharge({ rig: true });
    await delay(180);
    await capture('23-bull-rig-windup');
    await check(scene + '.lightChatShow?.phase === "charge" && ' + scene + '.lightChatLocksPlayer()',
      'A leftward rigged bull catches the stationary navigator');
    await capture('24-bull-rig-charge');
    await check(scene + '.lightChatShow?.phase === "dizzy"', 'The rigged companion also falls after the paired run');
    await delay(350);
    await capture('25-bull-rig-dizzy');
    await check('!' + scene + '.lightChatShow', 'The rigged bull show completes');

    await startCharge({ rig: true, open: true });
    const up = { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 };
    const shift = { key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 };
    await call('Input.dispatchKeyEvent', { type: 'keyDown', ...up });
    try {
      await call('Input.dispatchKeyEvent', { type: 'keyDown', ...shift, modifiers: 8 });
      await call('Input.dispatchKeyEvent', { type: 'keyUp', ...shift });
      await check(scene + '.player.y < 508 && Math.abs(' + scene + '.player.x - 885) < 5',
        'ArrowUp and Shift dash perpendicular to the bull line');
    } finally {
      await call('Input.dispatchKeyEvent', { type: 'keyUp', ...up });
    }
    await check(scene + '.__acceptBullBrake?.y === 555',
      'The rigged companion brakes on its original line when the player darts sideways');
    if (screenshots) await check(scene + '.lightChatShow?.phase === "brake"', 'Rigged braking is visible for the screenshot');
    await capture('26-bull-rig-brake');
    await check(scene + '.lightChatShow?.phase === "stare" && ' + scene +
      '.lightChatShow.actor.facing === 1 && ' + scene + '.lightChatShow.actor.reaction?.text',
      'The companion turns toward the player and delivers the miss reaction');
    await capture('27-bull-rig-stare');
    await ev(`(() => {
      const s = ${scene};
      s.player.x = s.player.previous.x = s.lightChatShow.actor.x - 80;
      s.player.y = s.player.previous.y = 580;
    })()`);
    await check(scene + '.lightChatShow?.phase === "stare" && ' + scene + '.lightChatShow.actor.facing === -1',
      'The staring companion follows the player on the other side');
    await capture('28-bull-rig-stare-tracks-player');
    await check('!' + scene + '.lightChatShow', 'The rigged companion releases control after the miss');

    for (const rig of [false, true]) {
      for (const [label, evaded, bystander, falls] of [
        ['solo', true, false, 1], ['bystander', true, true, 2], ['paired', false, true, 3],
      ]) {
        await startCharge({ rig, bystander, edge: !bystander });
        if (evaded) await sideDash();
        await check(`${scene}.lightChatShow?.phase === 'dizzy' && ${scene}.lightChatShow.age >= .19`,
          `The ${label} collision reaches the dizzy slide (${rig ? 'rig' : 'standee'})`);
        assert.equal(await ev(scene + '.lightChatShow.falls.size'), falls);
        assert.equal(await ev(scene + '.lightChatLocksPlayer()'), !evaded);
        assert.equal(await ev(`${scene}.effects.effects.filter(fx => fx.orbit && fx.owner === ${scene}.lightChatShow).length`), falls);
        const prefix = `bull-${rig ? 'rig' : 'standee'}-${label}`;
        await capture(prefix + '-slide');
        await delay(220);
        await capture(prefix + '-dizzy');
        await check('!' + scene + '.lightChatShow', 'The dizzy show releases all participants');
      }
    }

    await ev(d + '.querySelector("#system-btn").click()');
    await ev(d + '.querySelector("#immerse-btn").click()');
    await check('StarportWorldDock.immersive && ' + scene + '.state.immersive', 'Embedded room enters immersive mode');
    await check(d + '.querySelector("#esc-menu").hidden', 'Close immersive settings');
    await place();
    await ev(d + '.querySelector("#viewport-wrap").focus()');
    await ev(w + '.chatAction="spin_celebrate"');
    await press('s', 'KeyS');
    await check('!' + form + '.hidden', 'Chat opens in immersive mode');
    await call('Input.insertText', { text: '一起玩吧' });
    await press('Enter', 'Enter');
    await check(scene + '.lightChatShow?.phase==="impact"', 'Hug is playing before the approval arrives');
    const pendingWork = await hub.runner.start(desk.id, 'Cross-room approval');
    const modal = d + '.querySelector("#host-attention-overlay")';
    const action = modal + '.querySelector("[data-process]")';
    await check(modal + '.open && !' + action + '.disabled && ' + modal +
      '.querySelector("[data-location]").textContent.includes("远处的审批")', 'Cross-room subtask opens the approval dialog');
    const pausedAge = await ev(`(${w}.savedShow=${scene}.lightChatShow).age`);
    assert.equal(await ev(modal + '.querySelector("[data-return]").hidden'), true);
    await capture('16-immersive-approval');
    await press('f', 'KeyF');
    const workbench = 'document.querySelector("#world-return-room")';
    await check('!' + workbench + '.hidden && !!document.querySelector("#approvals button") && StarportWorldDock.immersive',
      'Physical F routes to the live remote approval while preserving the immersive lock');
    await ev(workbench + '.click()');
    await check(modal + '.open && !' + action + '.disabled', 'The pending approval can be reopened after an early return');
    assert.equal(await ev(scene + '.state.roomId'), 'default');
    assert.equal(await ev(w + '.savedShow===' + scene + '.lightChatShow'), true);
    assert.equal(await ev(w + '.savedShow.age'), pausedAge);
    const buttonPoint = await ev(`(() => {
      const a = ${action}.getBoundingClientRect();
      const f = ${frame}.getBoundingClientRect();
      return { x: f.x + a.x + a.width / 2, y: f.y + a.y + a.height / 2 };
    })()`);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await call('Input.dispatchMouseEvent', { type, ...buttonPoint, button: 'left', clickCount: 1 });
    }
    await check('!!document.querySelector("#approvals button") && !' + workbench + '.hidden',
      'The approval button also routes to the pending subtask');
    await ev('document.querySelector("#approvals button").click()');
    await until(() => answered.some(row => row.id === 'cross-room-permission'), 'The real runner receives the approval');
    await check('!document.querySelector("#approvals button")', 'Approval clears while the job keeps running');
    await ev(workbench + '.click()');
    await check('!' + scene + '.lightChatShow && ' + w + '.savedShow.phase === "impact" && ' + w + '.savedShow.age + ' + w + '.savedShow.windup >= .7 && ' + scene +
      '.state.roomId===' + js('default') + ' && StarportWorldDock.immersive', 'The original hug resumes to completion in the same room');
    assert.equal(await ev(modal + '.open'), false);
    await ev(`(() => {
      const s=${scene}, p=s.player, computer=s.furniture.find(row=>row.kind==='host-pc');
      const point=s.furnitureApproachPoints(computer)[0];
      s.releaseSeat(p);
      Object.assign(p,point); Object.assign(p.previous,point);
      s.interactionHeading={x:0,y:-1};
      ${d}.querySelector("#viewport-wrap").focus();
      const original=s.drawKeyHint.bind(s);
      s.drawKeyHint=(ctx,x,y)=>{ ${w}.pcMarker={x,y}; original(ctx,x,y); };
      s.activateInteraction('interact',computer,{approach:true});
    })()`);
    await check('StarportWorldDock.immersive && !document.querySelector("#world-dock").hidden',
      'Mouse-equivalent computer interaction keeps the immersive lock');
    await check(w + '.pcMarker && ' + scene + '.getActionTarget("furniture")?.kind==="host-pc"', 'Computer displays its W micro-label nearby');
    await capture('space-immersive-computer');
    await ev(`(() => {
      const proto = ${w}.MessagePort.prototype, post = proto.postMessage;
      proto.postMessage = function (data, ...rest) {
        if (data?.type === 'released') window.__worldRelease = [data.releaseId, ${canvas}.width, ${canvas}.height];
        return post.call(this, data, ...rest);
      };
    })()`);
    await press('e','KeyE');
    assert.ok(await ev('StarportWorldDock.immersive'));
    await press('w','KeyW');
    await check('!StarportWorldDock.immersive && document.querySelector("#world-dock").hidden && ' + frame + '.getAttribute("src")==="about:blank"',
      'Physical W alone exits immersive mode from the computer');
    await capture('planet-return-to-conversation');
    const [releaseId, width, height] = await ev('window.__worldRelease');
    assert.ok(releaseId, 'World acknowledges the release request with its ID');
    assert.deepEqual([width, height], [0, 0], 'Canvas is released before the world acknowledges disposal');
    finishDesk();
    await pendingWork.done;
    await ev('localStorage.setItem("starport-world-esc-action","exit"); document.querySelector("#theme-cover-button").click()');
    await check(d + '?.querySelector("#entry-curtain")?.hidden && ' + canvas + '?.width>0 && ' + escSelect +
      '?.value==="exit"', 'Exit preference persists when Little Planet is ready again');
    await ev(resumeView);
    await press('Escape', 'Escape');
    await check('document.querySelector("#world-dock").hidden && ' + frame + '.getAttribute("src")==="about:blank"',
      'Esc in exit mode unloads Little Planet');
    assert.deepEqual(errors, []);
  });

test('Edge starts with an empty planet and admits only successful conversation partners live', {
  skip: !existsSync(edge), timeout: 90000,
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-first-chat-edge-'));
  const ids = ['claude', 'mcode', 'deepseek'];
  const registry = {
    list: async () => ids.map(id => ({ ...PROVIDERS[id], installed: true, loggedIn: true })),
    resolve: () => ({ command: process.execPath }),
    probe: async () => ({ loggedIn: true }),
    record() {},
  };
  const adapter = async ({ emit }) => emit({ type: 'replace', text: 'First reply from isolated test adapter.' });
  const hub = createHub({ dataDir: join(dir, 'data'), port: 0, mobilePort: 0, registry,
    seedBuiltinWorkbenchCompanions: true,
    implementations: { claude: adapter, mcode: adapter } });
  t.after(() => hub.close());
  const port = await hub.listen();
  assert.notEqual(port, 3210);
  await hub.plugins.queue;
  hub.workflows.updateCompanion('default_claude', { gears: [
    { id: 'sonnet', name: 'Sonnet', provider: 'claude', model: 'sonnet' }
  ] });
  const origin = 'http://127.0.0.1:' + port;
  const main = await readFile(new URL('../public/world/main.js', import.meta.url), 'utf8');
  const sceneModule = main.match(/from '\.\/(scenes\/living-room\.js[^']*)'/)[1];
  const desktop = await browser(t, join(dir, 'desktop'));
  const independent = await browser(t, join(dir, 'standalone'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 8 }));
  const instrument = async (surface, contextId) => {
    await surface.evaluate(`(async () => {
      const { LivingRoomScene } = await import(${JSON.stringify('/world/' + sceneModule)});
      const render = LivingRoomScene.prototype.render;
      LivingRoomScene.prototype.render = function (...args) {
        window.__firstChatScene = this;
        return render.apply(this, args);
      };
      return true;
    })()`, contextId);
  };
  await desktop.call('Network.enable');
  await desktop.call('Network.setBlockedURLs', { urls: ['*/api/desktop/fullscreen'] });
  await desktop.call('Page.navigate', { url: origin + '/' });
  await independent.call('Page.navigate', { url: origin + '/world/' });
  const ev = desktop.evaluate;
  const frame = 'document.querySelector("#world-frame")';
  const doc = frame + '.contentDocument';
  const scene = frame + '.contentWindow.__firstChatScene';
  const check = (expr, label) => until(() => ev(expr), label);
  const welcomeClaude = 'document.querySelector(".welcome-companion-card[data-companion-id=default_claude] .welcome-companion-gear")';
  await check(welcomeClaude, 'Claude’s welcome gear is ready');
  await ev('document.querySelector("#theme-cover-button").click()');
  await check(doc + '?.querySelector("#world-canvas")', 'Embedded planet document loaded');
  const { frameTree } = await desktop.call('Page.getFrameTree');
  const id = frameTree.childFrames.find(row => new URL(row.frame.url).pathname === '/world/').frame.id;
  await until(() => desktop.contexts.has(id), 'Embedded context ready');
  await instrument(desktop, desktop.contexts.get(id));
  await until(() => independent.evaluate('location.pathname === "/world/"'), 'Independent planet document loaded');
  await instrument(independent);
  await check(scene + '?.state?.roomId === "default"', 'Embedded living room ready');
  await until(() => independent.evaluate('window.__firstChatScene?.state?.roomId === "default"'), 'Independent living room ready');
  assert.deepEqual(await ev(scene + '.companions.map(a => a.id)'), []);
  assert.deepEqual(await independent.evaluate('window.__firstChatScene.companions.map(a => a.id)'), []);

  for (const [button, dialog] of [['bond-guide-btn', 'bond-guide'], ['minigames-btn', 'minigames-panel']]) {
    await check(`${doc}.querySelector("#${button}").click(), ${doc}.querySelector("#${dialog}").open`, dialog + ' opens in an empty room');
    if (dialog === 'minigames-panel') {
      await ev(doc + '.querySelector("[data-game]").click()');
      assert.equal(await ev(doc + '.querySelector("[data-play]").disabled'), true);
    }
    await ev(doc + '.querySelector("#' + dialog + '").close()');
  }
  const speakerCall = await ev(`(() => {
    const s = ${scene}, actor = s.player;
    const speaker = s.furniture.find(row => row.kind === "music-speaker");
    const music = ${doc}.defaultView.StarportMusic;
    const play = music.quickWorldPlayback;
    let requested;
    music.quickWorldPlayback = async details => { requested = details; return true; };
    try {
      Object.assign(actor, s.furnitureApproachPoints(speaker)[0]);
      s.handleKeyDown({ code: s.state.keybinds.furniture });
      return { requested, speakerId: speaker.id };
    } finally {
      music.quickWorldPlayback = play;
    }
  })()`);
  assert.deepEqual(speakerCall.requested, { speakerId: speakerCall.speakerId });
  await ev(`${scene}.context.interact(${scene}.furniture.find(row => row.kind === "host-pc"))`);
  await check('document.querySelector("#world-dock").hidden', 'Computer returns to the text workspace');

  await ev(welcomeClaude + '.parentElement.querySelector(".welcome-companion-pick").click()');
  await check('currentId() === "claude"', 'Selected Claude on welcome page');
  await ev(`(() => {
    const prompt = document.querySelector("#prompt");
    prompt.value = "Hello from Edge";
    prompt.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector("#send").click();
  })()`);
  await check('state.messages.some(row => row.role === "assistant" && row.status === "complete")', 'First successful conversation');
  await check('document.querySelector("#sidebar-companion-list [data-companion-id=default_claude]")', 'Private workbench first turn welcomes its companion');
  assert.equal(hub.store.chat(await ev('state.chat.id')).world_visible,0,
    'The workbench conversation stays private when its companion appears');
  await until(() => independent.evaluate(
    'JSON.stringify(window.__firstChatScene.companions.map(a => a.resident.companionId)) === "[\\"default_claude\\"]"'),
  'The first successful workbench reply welcomes Claude to the independent planet');
  const worldChat = hub.store.newChat({ provider: 'claude', workspace: dir, options: { claude: { model: 'sonnet' } } });
  await (await hub.runner.start(worldChat.id, 'Hello from the planet')).done;
  assert.equal(await independent.evaluate('window.__firstChatScene.companions.length'),1,
    'The later planet reply does not place a duplicate companion');
  await ev('document.querySelector("#theme-cover-button").click()');
  await check(scene + '?.companions?.some(a => a.resident.companionId === "default_claude")', 'Embedded planet catches up on reveal');

  const mini = hub.store.newChat({ provider: 'mcode', workspace: dir, options: { mcode: { model: 'MiniMax-M2.1' } } });
  await (await hub.runner.start(mini.id, 'Hello MiniMax')).done;
  await check(scene + '.companions.length === 2 && ' + scene + '.companions.some(a => a.spriteSet?.idle === "minimax_idle")',
    'Previously open embedded planet receives MiniMax');
  await until(() => independent.evaluate('window.__firstChatScene.companions.length === 2'), 'Independent planet receives MiniMax');
  assert.deepEqual(await ev(scene + '.companions.map(a => a.resident.companionId)'), ['default_claude', 'default_minimax']);
  assert.deepEqual([...desktop.errors, ...independent.errors], []);
  t.diagnostic('Isolated Edge hub port ' + port);
});

test('Edge shows the activation hint once after visible entry, with responsive and non-blocking controls',
  { skip: !existsSync(edge), timeout: 90000 }, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'starport-entry-hint-edge-'));
    const hubOptions = { port: 0, mobilePort: 0, registry: {
      list: async () => [], resolve: () => ({ command: process.execPath }), probe: async () => ({ loggedIn: true }), record() {},
    }, implementations: { codex: async ({ emit }) => emit({ type: 'replace', text: 'Hello' }) } };
    const standalone = createHub({ ...hubOptions, dataDir: join(dir, 'standalone') });
    const embedded = createHub({ ...hubOptions, dataDir: join(dir, 'embedded') });
    t.after(async () => { await standalone.close(); await embedded.close(); });
    const port = await standalone.listen();
    const embeddedPort = await embedded.listen();
    assert.notEqual(port, 3210);
    assert.notEqual(embeddedPort, 3210);
    const { call, evaluate, errors } = await browser(t, join(dir, 'profile'));
    t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 8 }));
    const origin = 'http://127.0.0.1:' + port;
    const hint = 'document.querySelector("#world-first-entry-hint")';
    const ready = 'document.querySelector("#world-canvas")?.dataset.ready === "true"';
    const key = 'world.firstEntryActivationHintShown';
    const state = () => fetch(origin + '/api/world/state', { headers: { 'X-Hub-Token': standalone.token } }).then(r => r.json());
    const check = (expr, label) => until(() => evaluate(expr), label);
    assert.deepEqual((await state()).layout.residents, []);
    await call('Page.addScriptToEvaluateOnNewDocument', { source: `
      if (location.port === "${port}") {
        localStorage.setItem("starport-language", "zh");
        const fetchApp = window.fetch;
        window.hintRequests = 0;
        window.fetch = function (url, options) {
          if (url === "/api/world/first-entry-hint" && ++window.hintRequests === 1) {
            return Promise.reject(new TypeError("Simulated failed first-entry write"));
          }
          return fetchApp.call(this, url, options);
        };
      }
    ` });
    await call('Page.navigate', { url: origin + '/world/' });
    await check(ready + ' && !' + hint + '.hidden', 'The first visible entry shows the hint after loading');
    assert.equal(await evaluate(hint + '.querySelector("[role=status]").textContent'),
      '每与一位星港默认 AI 娘成功对话一次，就会在小星球里激活一位 AI 娘。');
    assert.equal(await evaluate('document.activeElement.id'), 'viewport-wrap');
    assert.equal((await state()).firstEntryActivationHintShown, false);
    const checkLayout = async (width, height, mobile) => {
      await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
      assert.equal(await evaluate(`(() => {
        const card = ${hint};
        const rect = card.getBoundingClientRect();
        const text = card.querySelector("p").getBoundingClientRect();
        const button = card.querySelector("button").getBoundingClientRect();
        const hud = document.querySelector("#roam-hud").getBoundingClientRect();
        return rect.width > 0 && rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight &&
          rect.top >= hud.bottom && text.right <= button.left && button.right <= rect.right &&
          document.elementFromPoint(text.left + 1, text.top + 1).id === "world-canvas" &&
          document.elementFromPoint(button.left + 2, button.top + 2).tagName === "BUTTON";
      })()`), true, `Hint stays within the ${width}px viewport and leaves the canvas clickable`);
    };
    for (const [theme, width, height, mobile] of [
      ['sea', 1440, 900, false], ['port', 440, 780, false], ['deep-space', 390, 844, true],
    ]) {
      await evaluate(`StarportTheme.set(${JSON.stringify(theme)})`);
      await checkLayout(width, height, mobile);
    }
    await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await evaluate('document.querySelector("#build-btn").click()');
    await check(hint + '.hidden', 'Build mode hides the hint');
    await evaluate('document.querySelector("#finish-build-btn").click()');
    await check('!' + hint + '.hidden', 'Leaving build mode restores the hint');

    const main = await readFile(new URL('../public/world/main.js', import.meta.url), 'utf8');
    const sceneModule = main.match(/from '\.\/(scenes\/living-room\.js[^']*)'/)[1];
    await evaluate(`(async () => {
      const { LivingRoomScene } = await import(${JSON.stringify('/world/' + sceneModule)});
      const render = LivingRoomScene.prototype.render;
      LivingRoomScene.prototype.render = function (...args) {
        window.hintTestScene = this;
        return render.apply(this, args);
      };
    })()`);
    await check('!!window.hintTestScene', 'The living room keeps drawing with the hint visible');
    await evaluate('window.beforeWalkX = hintTestScene.playerFloorPoint.x');
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
    await check('Math.abs(hintTestScene.playerFloorPoint.x - beforeWalkX) > 4', 'Movement works with the hint visible');
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });

    const chat = standalone.store.newChat({ provider: 'codex', workspace: dir, options: { codex: { model: 'gpt-5.5' } } });
    await (await standalone.runner.start(chat.id, 'Hello')).done;
    await check('hintTestScene.companions.length === 1', 'A successful chat adds the first companion');
    await evaluate('hintTestScene.lightChatTarget = () => hintTestScene.companions[0]');
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83 });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83 });
    await check('!document.querySelector("#world-light-chat").hidden && ' + hint + '.hidden', 'Light chat hides the hint');
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await check('!' + hint + '.hidden', 'Closing light chat restores the hint');
    await evaluate(`document.querySelector("#minigames-btn").click();
      document.querySelector("[data-game=minigame]").click();
      document.querySelector("[data-party] button").click();
      document.querySelector("[data-play]").click();`);
    await check('!document.querySelector("#scene-controls").hidden && document.querySelector("#scene-loading").hidden && ' +
      hint + '.hidden', 'The hint stays hidden in the active minigame');
    await evaluate('document.querySelector("#leave-scene-btn").click()');
    await check('!' + hint + '.hidden', 'Returning from the minigame restores the hint');
    await evaluate(hint + '.querySelector("button").click()');
    await check(hint + '.hidden && window.hintRequests === 2', 'Dismissing hides the hint and retries the failed write');
    await until(() => standalone.store.setting(key), 'The retry persisted the marker');
    await call('Page.reload');
    await check(ready + ' && ' + hint + '.hidden && window.hintRequests === 0', 'Reloading does not show or send the hint again');

    const host = 'http://127.0.0.1:' + embeddedPort;
    await call('Page.navigate', { url: host + '/world/assets/manifest.json' });
    await check('location.port === "' + embeddedPort + '" && !!document.body', 'Isolated host is ready');
    await evaluate(`(() => {
      localStorage.setItem("starport-language", "en");
      const frame = window.testFrame = document.createElement("iframe");
      frame.hidden = true;
      frame.width = "390";
      frame.height = "700";
      frame.src = "/world/?embed=1";
      window.StarportWorldDock = { isEmbedVisible: () => !frame.hidden };
      window.setCovered = covered => {
        frame.hidden = covered;
        document.dispatchEvent(new Event("starport-world-coverage"));
      };
      document.body.prepend(frame);
    })()`);
    const childHint = hint.replace('document', 'testFrame.contentDocument');
    const childReady = ready.replace('document', 'testFrame?.contentDocument');
    await check(childReady + ' && ' + childHint + '.hidden', 'Hidden preload reaches ready without displaying the hint');
    assert.equal(embedded.store.setting(key), null);
    await evaluate('setCovered(false)');
    await check('!' + childHint + '.hidden', 'Uncovering the preloaded room shows the hint');
    assert.equal(await evaluate(childHint + '.querySelector("[role=status]").textContent'),
      'Your first successful chat with each built-in Starport companion unlocks her in Little Planet.');
    assert.equal(await evaluate(childHint + '.querySelector("button").textContent'), 'Got it');
    await until(() => embedded.store.setting(key), 'Showing records the marker before dismissal');
    await evaluate('setCovered(true); setCovered(false)');
    await check(childHint + '.hidden', 'Warm re-entry keeps the already-presented hint hidden');
    assert.deepEqual(errors, []);
    t.diagnostic(`Isolated hub ports ${port} and ${embeddedPort}`);
});

test('Edge renders straight and curved friend trains, the cushion and happy rig heads', {skip:!existsSync(edge),timeout:60000}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),'starport-friend-train-'));
  const hub=createHub({dataDir:join(dir,'data'),port:0,mobilePort:0});
  t.after(()=>hub.close());
  const port=await hub.listen();
  const {call,evaluate,errors}=await browser(t,join(dir,'edge'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:8}));
  await call('Page.navigate',{url:'http://127.0.0.1:'+port+'/world/assets/manifest.json'});
  await until(()=>evaluate('location.pathname==="/world/assets/manifest.json"'),'asset origin ready');
  const result=await evaluate(`(async()=>{
    const {LivingRoomScene}=await import('/world/scenes/living-room.js');
    const {Camera}=await import('/world/engine/camera.js');
    const {DEFAULT_KEYBINDS}=await import('/world/keybinds.js');
    const {resetMovement}=await import('/world/engine/movement.js');
    const {startPlay}=await import('/world/engine/play-shows.js');
    const manifest=await (await fetch('/world/assets/manifest.json')).json();
    const ids=['xiaofeiyu','claude','gemini'];
    const rigs=new Map(Object.entries(manifest.rigs));
    const wanted=new Set(['living_room_floor_topdown']);
    for(const id of ['protagonist',...ids]){
      const rig=rigs.get(id+'_idle');
      for(const key of [id+'_idle',id+'_happy',rig.happyHead,...rig.parts.map(p=>p.assetId)])wanted.add(key);
    }
    const assets=new Map();
    await Promise.all(manifest.assets.filter(a=>wanted.has(a.id)).map(async a=>{
      const image=new Image();image.src='/world/assets/'+(a.webp||a.file);await image.decode();
      assets.set(a.id,{...a,image,mask:Uint8Array.of(255)});
    }));
    const canvas=document.createElement('canvas');canvas.width=1376;canvas.height=768;
    const ctx=canvas.getContext('2d'),camera=new Camera(1376,768),s=new LivingRoomScene();
    camera.resize(canvas.width,canvas.height);
    s.enter({camera,canvas,assets,rigs,keys:new Set(),motion:true,musicPlaying:()=>false,interact(){},
      landmarkColors:()=>({accent:'#fff',panel:'#111',ink:'#fff'})});
    s.syncShellState({roomId:'train',mode:'roam',keybinds:DEFAULT_KEYBINDS,room2d:{version:2,items:[]},
      residents:['default_deepseek','default_claude','default_gemini'].map(id=>({id,companionId:id})),status:()=>null});
    s.companionMood=()=>'idle';
    s.actors.forEach((a,i)=>{
      resetMovement(a,{x:1310-i*48,y:555+2*i*i});
      if(i){const id=ids[i-1];a.spriteSet={idle:id+'_idle',happy:id+'_happy'};a.rigBase=id+'_idle';s.handTrain.join(a,0);}
    });
    if(!startPlay(s,'kirby_friend_train',s.companions[0]))throw Error('dispatch');
    let heads=[];
    for(let i=0;i<215;i++){
      s.fixedUpdate(1/60);
      if(i%3===0)s.render(ctx,1);
      if(i===162)heads=s.spriteRows(1).rows.filter(r=>s.handTrain.has(r.entity.original))
        .map(r=>r.transform.layers?.find(l=>l.id==='head')?.asset.id===s.rigFor(r.entity.original).happyHead);
    }
    const turned=Math.abs(s.player.y-555)>30, parked=!s.playShow;
    s.boxes=[];s.furniture=[];
    s.actors.forEach((a,i)=>resetMovement(a,{x:710-i*42,y:593+i*6}));
    s.handTrain.tip={x:s.player.x,y:s.player.y};
    s.handTrain.trail=s.actors.map(({x,y})=>({x,y})).reverse();
    if(!startPlay(s,'kirby_friend_train',s.companions[0]))throw Error('straight dispatch');
    for(let i=0;i<49;i++)s.fixedUpdate(1/60);
    s.render(ctx,1);
    const straight=s.actors.every(actor=>actor.y===593);
    for(let i=49;i<215;i++)s.fixedUpdate(1/60);
    return {heads,turned,parked,straight,travel:s.player.x-710,straightParked:!s.playShow};
  })()`);
  assert.deepEqual(result,{heads:[true,true,true],turned:true,parked:true,straight:true,travel:150,straightParked:true});
  assert.deepEqual(errors,[]);
});
