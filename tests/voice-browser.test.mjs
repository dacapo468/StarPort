import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createHub } from '../src/server.mjs';
import { PROVIDERS } from '../src/providers.mjs';
import { startEdge, edge } from './edge-session.mjs';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'starport-dictation-'));
  const registry = { list: async () => [{ ...PROVIDERS.codex, installed: true, loggedIn: true }],
    probe: async () => ({ loggedIn: true }), models: async () => ({ source: 'manual' }), resolve: () => null };
  const hub = createHub({ dataDir: dir, port: 0, mobilePort: 0, registry, muteAlerts: true,
    workshopOptions: { autoRefresh: false }, mobileOptions: { scan: () => ({ lan: [{ name: 'test', ip: '192.168.1.9' }],
      tailscaleIp: null, magicDns: null }), probe: async () => ({}) } });
  const clients = [];
  t.after(async () => {
    for (const browser of clients) await browser.close();
    await hub.close();
    await rm(dir, { force: true, recursive: true, maxRetries: 10, retryDelay: 200 });
  });
  const url = 'http://127.0.0.1:' + await hub.listen();
  assert.notEqual(hub.server.address().port, 3210);
  if (hub.plugins.listCatalog().plugins.some(p => p.id === 'voice-input')) await hub.plugins.setEnabled('voice-input', false);
  const stats = { setup: false, requests: [], frames: 0, cancels: 0, finishes: 0 };
  hub.plugins.voice.attach({
    assets: {
      status: async () => ({ ready: stats.setup, supported: true, total: 1048576, ...stats.model }),
      start() { stats.model = { phase: 'download', received: 0 }; },
      async cancel() { stats.model = {}; },
      async remove() { stats.model = {}; stats.setup = false; },
    },
    async start(words) { stats.requests.push(words); },
    async push(bytes) { stats.frames++; assert.ok(bytes.length <= 64000); return '实时预览'; },
    async finish() { stats.finishes++; await delay(40); return '嗯，星港，先用 codex 再用 deepseek。'; },
    cancel() { stats.cancels++; },
  });
  return { hub, url, dir, stats, clients };
}

test('dictation HTTP routes check local origin and device pairing, and isolate audio from other devices', async t => {
  const { hub, url, stats } = await fixture(t);
  const send = (origin, path, data = {}, extra = {}, method = 'POST') => fetch(origin + '/api/' + path, {
    method, headers: { Origin: origin, 'Content-Type': 'application/json', ...extra }, body: JSON.stringify(data),
  });
  const local = (path, data, override, method) => send(url, path, data, { 'X-Hub-Token': hub.token, ...override }, method);
  assert.equal((await local('voice/status')).status, 200);
  assert.equal((await local('voice/status', {}, { 'X-Forwarded-Host': 'example.invalid' })).status, 403);
  assert.equal((await local('voice/status', {}, { Origin: 'https://example.invalid' })).status, 403);
  assert.equal((await send(url, 'voice/status')).ok, false);
  const absent = await local('voice/start', { id: randomUUID(), source: 'offline', custom: '' });
  assert.equal(absent.status, 409);
  assert.equal((await absent.json()).error, 'voice_setup');
  stats.setup = true;
  // Constrain the paired-device listener to loopback for this test.
  const bind = hub.mobileServer.listen.bind(hub.mobileServer);
  hub.mobileServer.listen = (port, _host, done) => bind(port, '127.0.0.1', done);
  const enabled = await local('mobile/config', { enabled: true }, {}, 'PATCH');
  assert.equal(enabled.status, 200);
  const remote = 'http://127.0.0.1:' + hub.mobileServer.address().port;
  assert.equal((await send(remote, 'voice/status')).status, 401);
  const { qrSecret } = await (await local('mobile/pair-code')).json();
  const pair = await send(remote, 'mobile/pair', { qrSecret });
  assert.equal(pair.status, 200);
  const { deviceToken } = await pair.json();
  const phone = (path, data) => send(remote, 'voice/' + path, data, { 'X-Starport-Device': deviceToken });
  const status = await (await phone('status', { targets: true })).json();
  assert.ok(status.mobile && status.model.ready && !status.cloud && !status.targets);
  for (const action of ['install', 'remove', 'abort-install']) assert.equal((await phone(action)).status, 403);
  const id = randomUUID();
  assert.equal((await phone('start', { id, source: 'offline', custom: '' })).status, 200);
  const audio = { id, seq: 0, pcm: 'AAA=' };
  assert.equal((await local('voice/audio', audio)).status, 409);
  assert.deepEqual(await (await phone('audio', audio)).json(), { partial: '实时预览' });
  const result = await (await phone('finish', { id, seq: 1, smart: true })).json();
  assert.equal(result.text, '星港，先用 Codex 再用 DeepSeek。');
  assert.equal(result.editor, 'local');
});

test('dictation progress preserves the sweep across status updates and interpolates at 120 Hz',
  { skip: !existsSync(edge), timeout: 45000 }, async t => {
    const { url, dir, stats, clients } = await fixture(t);
    stats.model = { phase: 'download', received: 262144 };
    const browser = await startEdge(join(dir, 'edge'));
    clients.push(browser);
    const { evaluate: js, wait, call } = browser;
    await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await call('Page.navigate', { url });
    await wait('typeof state !== "undefined" && state.loaded && !!window.StarportVoice');
    await js('document.querySelector(".first-theme-dialog[open] button")?.click();StarportVoiceSettings.open()');
    await wait('$("#voice-progress").getAttribute("aria-valuenow")==="25"');
    assert.equal(await js('$("#voice-progress").getAttribute("role")'), 'progressbar');
    assert.equal(await js('$("#voice-progress").style.getPropertyValue("--voice-offset")'), '-75%');
    stats.model = { phase: 'unpack' };
    await js('StarportVoiceSettings.check()');
    await wait('$("#voice-progress span").getAnimations().length===1');
    assert.equal(await js('$("#voice-progress").hasAttribute("aria-valuenow")'), false);
    // Sample the browser's own transform curve on a 120 Hz timeline. This is
    // independent of the physical refresh rate of the machine running CI.
    const sweep = await js(`(async () => {
      const track = $('#voice-progress'), bar = track.firstElementChild;
      const animation = window.sweep = bar.getAnimations()[0];
      await animation.ready;
      const { duration, direction } = animation.effect.getTiming();
      animation.pause();
      const positions = [];
      for (let i = 0; i <= Math.floor(duration * 120 / 1000); i++) {
        animation.currentTime = i * 1000 / 120;
        positions.push(new DOMMatrixReadOnly(getComputedStyle(bar).transform).m41);
      }
      animation.play();
      return { positions, direction, distance: track.clientWidth - bar.getBoundingClientRect().width };
    })()`);
    assert.equal(sweep.direction, 'alternate');
    assert.ok(sweep.positions.length >= 120);
    assert.ok(Math.abs(sweep.positions[0]) < 0.1);
    assert.ok(Math.abs(sweep.positions.at(-1) - sweep.distance) < 1);
    assert.ok(sweep.positions.slice(1).every((x, i) => x > sweep.positions[i]));
    stats.model = { phase: 'verify' };
    await js('StarportVoiceSettings.check()');
    assert.equal(await js('$("#voice-progress span").getAnimations()[0]===window.sweep'), true);
    await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await wait('!$("#voice-progress span").getAnimations().length');
    assert.ok(await js('$("#voice-progress span").offsetWidth > 0'));
    stats.model = {};
    stats.setup = true;
    await js('StarportVoiceSettings.check()');
    assert.ok(await js('$("#voice-progress").hidden'));
    assert.deepEqual(browser.errors, []);
  });

test('first successful offline installation selects local cleanup even after closing settings and keeps later choices',
  { skip: !existsSync(edge), timeout: 60000 }, async t => {
    const { hub, url, dir, stats, clients } = await fixture(t);
    const browser = await startEdge(join(dir, 'edge'));
    clients.push(browser);
    const { evaluate: js, wait, click, call } = browser;
    await call('Page.addScriptToEvaluateOnNewDocument', { source: `
      localStorage.setItem('starport-language','zh');
      window.savedVoice = () => JSON.parse(localStorage.getItem('starport-dictation-v1') || '{}');
      window.micCalls = 0;
      navigator.mediaDevices.getUserMedia = async () => { micCalls++; throw Error('Unexpected microphone request'); };
    ` });
    const load = async () => {
      await call('Page.navigate', { url });
      await wait('typeof state !== "undefined" && state.loaded && !!window.StarportVoice');
      await js('document.querySelector(".first-theme-dialog[open] button")?.click()');
      await wait('!document.querySelector("dialog[open]")');
    };
    await load();
    const companions = hub.workflows.companions.bind(hub.workflows);
    const gear = { id: 'short', name: '本地润色', provider: 'ollama', model: 'example:1b' };
    hub.workflows.companions = () => [...companions(), { id: 'editor', name: '测试伙伴', gears: [gear] }];
    const open = async () => {
      await click('#voice-config');
      await wait('$("#voice-dialog").open && $("#voice-editor option:last-child").textContent.includes("example:")');
    };
    const selected = () => js('$("#voice-dialog [data-voice-kind][aria-pressed=true]").dataset.voiceKind');
    await open();
    assert.equal(await selected(), 'literal');
    assert.ok(await js('$("#voice-editor").disabled && !$("#voice-editor-row").hidden'));
    await click('#voice-install');
    await wait('!$("#voice-progress").hidden && !$("#voice-install").disabled');
    assert.equal(await selected(), 'literal');
    await click('#voice-install');
    await wait('$("#voice-progress").hidden && !$("#voice-install").disabled');
    assert.equal(await js('savedVoice().smart === true'), false);
    stats.model = { error: 'voice_integrity' };
    await js('StarportVoiceSettings.check()');
    assert.equal(await selected(), 'literal');
    await click('#voice-install');
    await wait('!$("#voice-progress").hidden');
    await click('#voice-shortcut');
    for (const type of ['keyDown','keyUp']) await call('Input.dispatchKeyEvent',
      { type, code: 'KeyJ', modifiers: 3, key: 'J', windowsVirtualKeyCode: 74 });
    await click('#voice-apply');
    await wait('!$("#voice-dialog").open && savedVoice().shortcut==="Ctrl+Alt+J"');
    assert.equal(await js('savedVoice().smart'), null);
    stats.model = {};
    stats.setup = true;
    await wait('savedVoice().smart===true && StarportVoiceSettings.prefs.smart && !$("#voice-dialog").open');
    assert.equal(await js('savedVoice().target'), '');
    assert.match(await js('$("#voice-summary").textContent'), /智能整理.*Ctrl\+Alt\+J/);
    await open();
    await wait('!$("#voice-editor").disabled');
    assert.equal(await selected(), 'smart');
    assert.equal(await js('$("#voice-editor").value'), '');
    assert.ok(await js('(()=>{const css=getComputedStyle($("#voice-editor"));return css.appearance!=="none" || ' +
      'css.backgroundImage!=="none"})()'), 'the model selector has a visible dropdown indicator');
    const pick = () => js('$("#voice-editor").selectedIndex=$("#voice-editor").options.length-1;' +
      '$("#voice-editor").dispatchEvent(new Event("change"));$("#voice-editor").value');
    const target = await pick();
    assert.ok(target);
    assert.match(await js('$("#voice-editor").title'), /example:1b.*本地润色/);
    assert.match(await js('$("#voice-editor-note").textContent'), /费用/);
    await click('#voice-close');
    await wait('!$("#voice-dialog").open && !StarportVoiceSettings.prefs.target');
    assert.equal(await js('savedVoice().target'), '');
    await open();
    await wait('!$("#voice-editor").disabled');
    assert.equal(await pick(), target);
    await click('#voice-apply');
    await wait('savedVoice().target && !$("#voice-dialog").open');
    assert.equal(await js('savedVoice().target'), target);
    await load();
    await open();
    await wait('!$("#voice-editor").disabled');
    assert.equal(await js('$("#voice-editor").value'), target);
    await click('[data-voice-kind=literal]');
    assert.equal(await js('$("#voice-editor").disabled'), true);
    await click('#voice-apply');
    await wait('!$("#voice-dialog").open && savedVoice().smart===false');
    await load();
    await open();
    assert.equal(await selected(), 'literal');
    await click('#voice-remove');
    await click('#voice-remove');
    await wait('!$("#voice-install").hidden');
    await click('#voice-install');
    await wait('!$("#voice-progress").hidden');
    stats.setup = true;
    stats.model = {};
    await wait('$("#voice-progress").hidden && !$("#voice-remove").hidden');
    assert.equal(await selected(), 'literal');
    assert.equal(await js('savedVoice().smart'), false);
    assert.equal(await js('savedVoice().target'), target);
    gear.model = 'example:2b';
    await js('StarportVoiceSettings.check(true)');
    assert.equal(await js('savedVoice().target'), '');
    assert.equal(await selected(), 'literal');
    assert.equal(await js('micCalls'), 0);
    assert.deepEqual(stats.requests, []);
    assert.deepEqual(browser.errors, []);
  });


test('setup in this dialog offers Start dictation only when ready, returns focus, and never opens the microphone early',
  { skip: !existsSync(edge), timeout: 50000 }, async t => {
    const { url, dir, stats, clients } = await fixture(t);
    const browser = await startEdge(join(dir, 'edge'));
    clients.push(browser);
    const { evaluate: js, wait, click, call, viewport, screenshot } = browser;
    await viewport(1024, 768);
    await call('Page.addScriptToEvaluateOnNewDocument', { source: [
      'localStorage.setItem("starport-language", "zh"); window.micCalls = 0;',
      `const statusFetch = window.fetch; window.fetch = async (url, options) => {
        const result = await statusFetch(url, options);
        return url === '/api/voice/status' && result.ok ? Response.json({ ...await result.json(), cloud: true }) : result;
      };`,
      'navigator.mediaDevices.getUserMedia = async () => { micCalls++; throw new DOMException("fixture", "NotAllowedError"); };'
    ].join('\n') });
    await call('Page.navigate', { url });
    await wait('typeof state !== "undefined" && state.loaded && !!globalThis.StarportVoice && !!globalThis.StarportVoiceSettings');
    await js('document.querySelector(".first-theme-dialog[open] button")?.click()');
    await wait('!document.querySelector("dialog[open]") && $("#voice-mic").getClientRects().length > 0');
    await js('StarportVoiceSettings.open()');
    await wait('!$("#voice-install").hidden');
    assert.match(await js('$("#voice-summary").textContent'), /未安装 · 首次需下载/);
    await click('#voice-close');
    await wait('!$("#voice-dialog").open && document.activeElement === $("#voice-mic")');
    await js('StarportSettings.open("general"); StarportVoiceSettings.open()');
    await click('#voice-install');
    await wait('!$("#voice-progress").hidden');
    stats.model = { phase: 'download', received: 390000, component: 'runtime', proxy: 'windows' };
    await js('StarportVoiceSettings.check(); $("#voice-offline").open = true; true');
    await wait('$("#voice-status").textContent.includes("正在下载运行库")');
    await js('applyLanguage("en")');
    await wait('$("#voice-summary").textContent.startsWith("Downloading ·")');
    await js('applyLanguage("zh")');
    const output = process.env.STARPORT_ROUND2_SCREENSHOTS;
    if (output) await screenshot(join(output, '08-voice-download-offline.png'));
    stats.model = { error: 'voice_download', reason: 'proxy_unreachable', proxy: 'windows' };
    await js('StarportVoiceSettings.check()');
    await wait('$("#voice-status").textContent.includes("无法连接代理")');
    assert.match(await js('$("#voice-status").textContent'), /Windows 系统代理/);
    assert.equal(await js('$("#voice-apply").textContent'), '完成');
    await click('#voice-install');
    await wait('!$("#voice-progress").hidden');
    stats.model = {};
    stats.setup = true;
    await wait('$("#voice-apply").textContent === "开始听写"');
    const engine = source => js('$("#voice-engine").value=' + JSON.stringify(source) + ';$("#voice-engine").dispatchEvent(new Event("change"));$("#voice-apply").textContent');
    assert.equal(await engine('cloud'), '完成');
    assert.equal(await engine('offline'), '开始听写');
    assert.equal(await js('micCalls'), 0);
    if (output) await screenshot(join(output, '09-voice-start-dictation.png'));
    await click('#voice-apply');
    await wait('micCalls === 1 && !$("#voice-dialog").open && !$("#settings-dialog").open');
    await wait('!StarportVoice.recording');
    assert.equal(stats.requests.length, 0);
    await js('StarportVoiceSettings.open()');
    await wait('$("#voice-dialog").open && $("#voice-apply").textContent === "完成"');
  });

test('a Workshop install can reuse a ready model without committing unsaved dictation settings',
  { skip: !existsSync(edge), timeout: 45000 }, async t => {
    const { hub, url, dir, stats, clients } = await fixture(t);
    const browser = await startEdge(join(dir, 'edge'));
    clients.push(browser);
    const { evaluate: js, wait, click, call } = browser;
    await call('Page.addScriptToEvaluateOnNewDocument', { source: `
      localStorage.setItem('starport-language','zh');
      window.EventSource = class extends EventSource {
        constructor(...args) { super(...args); if (this.url.includes('/api/events')) window.eventsForTest = this; }
      };
      window.savedVoice = () => JSON.parse(localStorage.getItem('starport-dictation-v1') || '{}');
      navigator.mediaDevices.getUserMedia = async () => { throw Error('Unexpected microphone request'); };
    ` });
    await call('Page.navigate', { url });
    await wait('typeof state !== "undefined" && state.loaded && window.eventsForTest?.readyState===1 && window.StarportVoiceSettings?.status');
    await js('document.querySelector(".first-theme-dialog[open] button")?.click()');
    await wait('!document.querySelector("dialog[open]")');
    await js('StarportSettings.open("general")');
    await wait('$("#settings-dialog").open && $("#voice-config").offsetWidth>0');
    assert.match(await js('$("#voice-summary").textContent'), /原文听写/);
    await click('#voice-config');
    await wait('$("#voice-dialog").open && !$("#voice-install").hidden');
    await click('[data-voice-kind=literal]');
    await js('$("#voice-words").value="未保存的词库"');
    stats.setup = true;
    hub.workshop.emit('voice-input', 'install');
    await wait('savedVoice().smart===true && !$("#voice-remove").hidden');
    assert.equal(await js('savedVoice().custom'), '');
    assert.equal(await js('savedVoice().target'), '');
    assert.ok(await js('$("[data-voice-kind=literal]").getAttribute("aria-pressed")==="true"'));
    await click('#voice-close');
    await wait('!$("#voice-dialog").open && StarportVoiceSettings.prefs.smart');
    assert.match(await js('$("#voice-summary").textContent'), /智能整理/);
    await click('#voice-config');
    await wait('$("#voice-dialog").open && $("#voice-words").value===""');
    assert.ok(await js('$("[data-voice-kind=smart]").getAttribute("aria-pressed")==="true"'));
    await click('[data-voice-kind=literal]');
    await click('#voice-apply');
    await wait('!$("#voice-dialog").open && savedVoice().smart===false');
    stats.setup = false;
    hub.workshop.emit('voice-input', 'remove');
    await wait('StarportVoiceSettings.status?.model?.ready===false');
    stats.setup = true;
    hub.workshop.emit('voice-input', 'install');
    await wait('StarportVoiceSettings.status?.model?.ready');
    assert.equal(await js('savedVoice().smart'), false);
    assert.deepEqual(stats.requests, []);
    assert.deepEqual(browser.errors, []);
  });

test('a late first-run check keeps a verbatim preference saved in another window',
  { skip: !existsSync(edge), timeout: 45000 }, async t => {
    const { url, dir, stats, clients } = await fixture(t);
    const browser = await startEdge(join(dir, 'edge'));
    clients.push(browser);
    const other = await browser.newWindow();
    for (const page of [browser, other]) {
      await page.call('Page.navigate', { url });
      await page.wait('typeof state!=="undefined" && state.loaded && window.StarportVoiceSettings?.status');
      await page.evaluate('document.querySelector(".first-theme-dialog[open] button")?.click()');
      await page.wait('!document.querySelector("dialog[open]")');
      assert.equal(await page.evaluate('StarportVoiceSettings.prefs.smart'), null);
    }
    await other.evaluate('StarportVoiceSettings.open()');
    await other.click('[data-voice-kind=literal]');
    await other.click('#voice-apply');
    await other.wait('!$("#voice-dialog").open');
    stats.setup = true;
    await browser.evaluate('StarportVoiceSettings.check()');
    assert.equal(await browser.evaluate('StarportVoiceSettings.prefs.smart'), false);
    assert.equal(await browser.evaluate('JSON.parse(localStorage.getItem("starport-dictation-v1")).smart'), false);
    assert.deepEqual([...browser.errors, ...other.errors], []);
  });

test('real AudioWorklet, composer, shortcuts and permissions use a synthetic stream without accessing hardware',
  { skip: !existsSync(edge), timeout: 90000 }, async t => {
    const { hub, url, dir, stats, clients } = await fixture(t);
    const chat = hub.store.newChat({ group_id: null, title: 'Dictation', workspace: dir });
    const next = hub.store.newChat({ group_id: null, title: 'Other', workspace: dir });
    const browser = await startEdge(join(dir, 'edge'));
    clients.push(browser);
    const { evaluate: js, wait, click, call, viewport } = browser;
    await viewport(1280, 840);
    await call('Page.addScriptToEvaluateOnNewDocument', { source: 'localStorage.setItem("starport-language","zh");' });
    await call('Page.navigate', { url });
    await wait('typeof state !== "undefined" && state.loaded && !!window.StarportVoice');
    await js('document.querySelector(".first-theme-dialog[open] button")?.click()');
    await js('openChat(' + JSON.stringify(chat.id) + ')');
    await wait('!document.querySelector("dialog[open]") && !state.openingChat');
    await js('window.micCalls=0;window.tracks=[];window.fakeAudio=[];window.getTestMedia=async()=>{' +
      'micCalls++;const a=new AudioContext();fakeAudio.push(a);await a.resume();const dest=a.createMediaStreamDestination();' +
      'const tone=a.createOscillator();tone.connect(dest);tone.start();tracks.push(...dest.stream.getTracks());return dest.stream};' +
      'navigator.mediaDevices.getUserMedia=getTestMedia;true');
    assert.equal(await js('navigator.mediaDevices.getUserMedia===getTestMedia'), true);
    const pointer = async (type, timestamp) => {
      const p = await js('(()=>{const r=$("#voice-mic").getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()');
      await call('Input.dispatchMouseEvent', { ...p, type, button: 'left', clickCount: 1, timestamp });
    };
    const tap = async (late = false) => {
      const down = Date.now() / 1000;
      await pointer('mousePressed', down);
      if (late) await delay(360);
      await pointer('mouseReleased', down + .05);
    };
    await tap();
    await wait('$("#voice-dialog").open && StarportVoiceSettings.status');
    assert.equal(await js('micCalls'), 0);
    assert.equal(await js('$("#voice-install").hidden'), false);
    stats.setup = true;
    await js('StarportVoiceSettings.check(true)');
    assert.equal(await js('StarportVoiceSettings.prefs.smart'), true);
    assert.equal(await js('StarportVoiceSettings.prefs.target'), '');
    for (const [theme, width, language] of [['light', 320, 'en'], ['port', 430, 'zh'], ['sea', 850, 'en'], ['deep-space', 1280, 'zh']]) {
      await viewport(width, 760);
      await js('StarportTheme.set("' + theme + '");applyLanguage("' + language + '")');
      assert.equal(await js('$("#voice-kind").textContent.trim()'), language === 'en' ? 'Dictation mode' : '听写模式');
      assert.equal(await js('$("#voice-editor-row span").textContent.trim()'), language === 'en' ? 'Cleanup model' : '整理用模型');
      assert.equal(await js('$("#voice-dialog [data-voice-kind][aria-pressed=true]").dataset.voiceKind'), 'smart');
      assert.notEqual(await js('getComputedStyle($("#voice-dialog [aria-pressed=true]"),"::before").content'), 'none');
      assert.equal(await js('$("#voice-dialog").scrollWidth <= $("#voice-dialog").clientWidth+1 && ' +
        '$("#voice-dialog .dialog-body").scrollWidth <= $("#voice-dialog .dialog-body").clientWidth+1'), true, theme);
      assert.equal(await js('$("#voice-heading").textContent.trim()'), language === 'en' ? 'Dictation' : '语音输入');
      assert.equal(await js('$("#voice-global-row").hidden'), true);
    }
    await js('$("#voice-words").value="波函数"');
    await click('#voice-shortcut');
    const key = (type, code = 'KeyJ', modifiers = 3) => call('Input.dispatchKeyEvent',
      { type, code, modifiers, key: code.slice(-1), windowsVirtualKeyCode: code.charCodeAt(code.length - 1) });
    await key('keyDown'); await key('keyUp');
    await click('#voice-apply');
    await wait('!$("#voice-dialog").open && !document.querySelector("dialog[open]")');
    assert.equal(await js('StarportVoiceSettings.prefs.shortcut'), 'Ctrl+Alt+J');
    const draft = value => js('$("#prompt").focus();$("#prompt").value=' + JSON.stringify(value) +
      ';$("#prompt").dispatchEvent(new Event("input",{bubbles:true}));true');
    const text = () => js('$("#prompt").value');
    await draft('开头｜结尾');
    await js('$("#prompt").setSelectionRange(2,3)');
    await js('document.fonts.ready.then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))');
    await wait('(()=>{const b=$("#voice-mic"),r=b.getBoundingClientRect();return b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()');
    await tap(true); // Fast physical tap, late delivery while a cold audio context starts.
    await wait('$("#voice-preview").textContent==="实时预览" && StarportVoiceMix.gain===0.12');
    assert.equal(await js('$("#voice-state").textContent'), '正在听 · 智能整理');
    assert.equal(await js('$("#voice-strip [aria-pressed], #voice-mode, [data-dictation-mode]")'), null);
    assert.equal(await text(), '开头｜结尾');
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    assert.equal(await text(), '开头｜结尾');
    assert.equal(await js('StarportVoice.busy'), true);
    assert.ok(stats.requests[0].includes('波函数'));
    await tap();
    await wait('!StarportVoice.busy && StarportVoiceMix.gain===1');
    const cleaned = '开头星港，先用 Codex 再用 DeepSeek。结尾';
    assert.equal(await text(), cleaned);
    assert.equal(await js('$("#prompt-enhance").hidden'), false);
    await click('#prompt-enhance');
    assert.equal(await js('$("#enhance-source").textContent'), cleaned);
    await click('#enhance-dismiss');
    assert.equal(await text(), cleaned);
    await click('#voice-revert');
    assert.equal(await text(), '开头嗯，星港，先用 Codex 再用 DeepSeek。结尾');
    await click('#voice-revert');
    assert.equal(await text(), cleaned);
    await draft('');
    await js('$("#voice-mic").dispatchEvent(new MouseEvent("contextmenu",{cancelable:true}))');
    await wait('$("#voice-dialog").open');
    await click('[data-voice-kind=literal]');
    await click('#voice-apply');
    await wait('!$("#voice-dialog").open');
    await pointer('mousePressed');
    await wait('$("#voice-preview").textContent==="实时预览"');
    assert.equal(await js('$("#voice-state").textContent'), '正在听 · 原文听写');
    await click('#voice-state');
    assert.equal(await js('StarportVoiceSettings.prefs.smart'), false);
    await delay(360);
    await pointer('mouseReleased');
    await wait('!StarportVoice.busy && !$("#voice-mic").disabled');
    assert.equal(await text(), '嗯，星港，先用 Codex 再用 DeepSeek。');
    assert.equal(await js('StarportVoiceSettings.prefs.smart'), false);
    assert.equal(stats.finishes, 2);
    await key('keyDown'); await key('keyUp');
    await wait('$("#voice-preview").textContent==="实时预览"');
    await browser.escape();
    await wait('!StarportVoice.busy && StarportVoiceMix.gain===1');
    assert.equal(stats.finishes, 2);
    await key('keyDown');
    await wait('$("#voice-preview").textContent==="实时预览"');
    await draft('newer draft');
    await delay(355); await key('keyUp');
    await wait('!StarportVoice.busy && !$("#voice-copy").hidden');
    assert.equal(await text(), 'newer draft');
    assert.match(await js('$("#voice-preview").textContent'), /DeepSeek/);
    await tap();
    await wait('$("#voice-preview").textContent==="实时预览"');
    await js('openChat(' + JSON.stringify(next.id) + ')');
    await wait('!StarportVoice.busy && StarportVoiceMix.gain===1');
    assert.equal(await text(), '');
    assert.equal(stats.finishes, 3);
    await js('navigator.mediaDevices.getUserMedia=async()=>{throw new DOMException("Denied","NotAllowedError")};true');
    await tap();
    await wait('!StarportVoice.busy && StarportVoiceMix.gain===1');
    assert.equal(await text(), '');
    await js('navigator.mediaDevices.getUserMedia=()=>new Promise(r=>window.allowMic=r);true');
    await tap();
    await wait('StarportVoice.busy && typeof allowMic==="function"');
    await browser.escape();
    await js('allowMic(getTestMedia());true');
    await wait('!StarportVoice.busy && tracks.length>=6 && tracks.every(t=>t.readyState==="ended")');
    assert.equal(await js('fakeAudio.length'), 6);
    await js('Promise.all(fakeAudio.map(a=>a.close()))');
    assert.ok(stats.cancels >= 2);
    assert.deepEqual(browser.errors, []);
  });

test('desktop microphone guidance tracks the native decision, retry, and cancellation without starting early',
  { skip: !existsSync(edge), timeout: 60000 }, async t => {
    const { hub, dir, url, clients, stats } = await fixture(t);
    stats.setup = true;
    const chat = hub.store.newChat({ group_id: null, title: 'Microphone', workspace: dir });
    const browser = await startEdge(join(dir, 'edge'), { syntheticMic: true });
    clients.push(browser);
    const { evaluate: js, wait, click, call, viewport } = browser;
    await call('Page.addScriptToEvaluateOnNewDocument', { source: `
      localStorage.setItem('starport-language', 'zh');
      window.__STARPORT_DESKTOP__ = { globalDictation: true };
      window.chrome.webview = Object.assign(new EventTarget(), { postMessage() {} });
      const query = navigator.permissions.query.bind(navigator.permissions);
      window.permission = Object.assign(new EventTarget(), { state: 'prompt' });
      navigator.permissions.query = p => p.name === 'microphone' ? Promise.resolve(permission) : query(p);
      const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      window.requests = [];
      navigator.mediaDevices.getUserMedia = options => new Promise((resolve, reject) => {
        requests.push({ allow: async () => resolve(window.lastStream = await capture(options)),
          fail: name => reject(new DOMException('Test failure', name)) });
      });
    ` });
    await viewport(1280, 800);
    await call('Page.navigate', { url });
    await wait('typeof state !== "undefined" && state.loaded && !!window.StarportVoice');
    await js('document.querySelector(".first-theme-dialog[open] button")?.click()');
    await js('openChat(' + JSON.stringify(chat.id) + ')');
    await wait('!document.querySelector("dialog[open]") && !state.openingChat');
    await js('$("#prompt").value="保留草稿";StarportVoiceSettings.check()');
    const tip = '$("#voice-permission").matches(":popover-open")';
    await click('#voice-mic');
    await wait(tip);
    assert.match(await js('$("#voice-state").textContent'), /左上角.*允许/);
    assert.match(await js('$("#voice-permission").textContent'), /允许.*Allow/);
    assert.ok(await js('$("#voice-time").hidden && $(".voice-meter").hidden'));
    assert.equal(await js('getComputedStyle($("#voice-permission")).pointerEvents'), 'none');
    assert.equal(stats.requests.length, 0);
    await js('requests[0].fail("NotAllowedError")');
    await wait('!StarportVoice.busy && !$("#voice-retry").hidden && !' + tip);
    assert.match(await js('$("#voice-state").textContent'), /权限/);
    await click('#voice-retry');
    await wait(tip);
    await js('permission.state="granted";permission.dispatchEvent(new Event("change"))');
    await wait('$("#voice-state").textContent==="正在打开麦克风…" && !' + tip);
    assert.equal(stats.requests.length, 0);
    await js('requests[1].allow()');
    await wait('$("#voice-preview").textContent==="实时预览" && !$("#voice-time").hidden');
    assert.equal(stats.requests.length, 1);
    assert.match(await js('lastStream.getAudioTracks()[0].label'), /fake/i);
    for (const [theme, width, language] of [['sea', 320, 'en'], ['port', 430, 'zh'], ['light', 890, 'en'], ['deep-space', 1280, 'zh']]) {
      await viewport(width, 760);
      await js('StarportTheme.set("' + theme + '");applyLanguage("' + language + '")');
      assert.ok(await js(`['#voice-strip','.voice-toolbar','#voice-state'].every(id => {
        const el = $(id);
        return el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1;
      })`), theme);
      assert.equal(await js('document.querySelectorAll("#voice-strip [aria-pressed], #voice-mode").length'), 0);
      assert.equal(await js('$("#voice-state").textContent'), language === 'en' ? 'Listening · Smart cleanup' : '正在听 · 智能整理');
    }
    await browser.escape();
    await wait('!StarportVoice.busy && !lastStream.active');
    await click('#voice-mic');
    await wait('requests.length===3');
    await delay(350);
    assert.equal(await js(tip), false);
    await js('requests[2].fail("NotFoundError")');
    await wait('!StarportVoice.busy && !$("#voice-retry").hidden');
    assert.match(await js('$("#voice-state").textContent'), /没有找到麦克风/);
    await click('#voice-retry');
    await js('requests[3].fail("NotReadableError")');
    await wait('!StarportVoice.busy && !$("#voice-retry").hidden');
    assert.match(await js('$("#voice-state").textContent'), /占用/);
    await browser.escape();
    assert.equal(await js('$("#voice-strip").hidden'), true);
    await js('permission.state="prompt";StarportVoiceSettings.open()');
    await wait('$("#voice-dialog").open && !$("#voice-global-row").hidden');
    await click('#voice-global');
    await wait(tip);
    assert.match(await js('$("#voice-global-note").textContent'), /左上角/);
    assert.equal(await js('$("#voice-apply").disabled'), true);
    await click('#voice-close');
    await wait('!$("#voice-dialog").open && !$("#voice-global").disabled && !' + tip);
    await js('requests[4].allow()');
    await wait('!lastStream.active');
    assert.equal(await js('StarportVoiceSettings.prefs.global'), false);
    await js('StarportVoiceSettings.open()');
    await click('#voice-global');
    await wait(tip);
    await js('requests[5].allow()');
    await wait('!lastStream.active && !$("#voice-apply").disabled && StarportVoiceSettings.prefs.global && !' + tip);
    await click('#voice-close');
    await wait('!$("#voice-dialog").open && !StarportVoiceSettings.prefs.global');
    // A failed module load can also produce an AbortError. It is not a busy device.
    await js('permission.state="granted";AudioWorklet.prototype.addModule=async()=>{throw new DOMException("Module","AbortError")};true');
    await click('#voice-mic');
    await wait('!StarportVoice.busy && !$("#voice-retry").hidden');
    assert.match(await js('$("#voice-state").textContent'), /音频处理失败/);
    await js('requests[6].allow()');
    await wait('!lastStream.active');
    assert.equal(await js('$("#prompt").value'), '保留草稿');
    assert.equal(stats.requests.length, 1);
    assert.deepEqual(browser.errors, []);
  });

test('a first global shortcut reports the active mode and retains a copy without changing the chat draft',
  { skip: !existsSync(edge), timeout: 60000 }, async t => {
    const { hub, dir, url, clients, stats } = await fixture(t);
    stats.setup = true;
    const chat = hub.store.newChat({ group_id: null, title: 'External dictation', workspace: dir });
    const browser = await startEdge(join(dir, 'edge'), { syntheticMic: true });
    clients.push(browser);
    const { evaluate: js, wait, call } = browser;
    await call('Page.addScriptToEvaluateOnNewDocument', { source: `
      localStorage.setItem('starport-language', 'zh');
      localStorage.setItem('starport-dictation-v1', JSON.stringify({ global: true, smart: true }));
      window.__STARPORT_DESKTOP__ = { globalDictation: true };
      window.packets = [];
      window.bridge = new EventTarget();
      window.hostEvent = (type, id, ok) => bridge.dispatchEvent(new MessageEvent('message',
        { data: { channel: 'starport-voice', type, id, ok, external: true } }));
      bridge.postMessage = data => {
        if (data.action !== 'voice') return;
        packets.push(data);
        if (data.value === 'register') setTimeout(() => hostEvent('registered', data.id, true));
      };
      window.chrome.webview = bridge;
      const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async options => (window.syntheticStream = await capture(options));
    ` });
    await call('Page.navigate', { url });
    await wait('typeof state !== "undefined" && state.loaded && window.StarportVoiceSettings?.registered');
    await js('document.querySelector(".first-theme-dialog[open] button")?.click()');
    await js('openChat(' + JSON.stringify(chat.id) + ')');
    await wait('!document.querySelector("dialog[open]") && !state.openingChat');
    assert.equal(await js('navigator.userActivation.hasBeenActive'), false);
    await js('$("#prompt").value="未发送";hostEvent("start","external-1")');
    await wait('packets.some(p => p.value==="progress" && p.text==="实时预览")');
    assert.match(await js('syntheticStream.getAudioTracks()[0].label'), /fake/i);
    assert.equal(await js('packets.find(p => p.value==="progress").mode'), '智能整理');
    await js('hostEvent("stop","wrong-id")');
    assert.ok(await js('StarportVoice.recording && !StarportVoice.busy'));
    await js('hostEvent("stop","external-1")');
    await wait('packets.some(p => p.value==="result")');
    assert.equal(await js('packets.find(p => p.value==="result").text'), '星港，先用 Codex 再用 DeepSeek。');
    await js('hostEvent("delivered","external-1",false)');
    await wait('!$("#voice-strip").hidden && !$("#voice-copy").hidden');
    assert.equal(await js('$("#prompt").value'), '未发送');
    assert.match(await js('$("#voice-preview").textContent'), /^星港/);
    await js('$("#voice-revert").click()');
    assert.match(await js('$("#voice-preview").textContent'), /^嗯，星港/);
    assert.equal(await js('$("#prompt").value'), '未发送');
    assert.equal(stats.finishes, 1);
    assert.equal(await js('syntheticStream.active'), false);
    await js('window.previousStream=syntheticStream;navigator.permissions.query=async()=>({state:"prompt"});' +
      'hostEvent("start","expired-grant")');
    await wait('packets.some(p=>p.id==="expired-grant"&&p.value==="cancel"&&p.text.includes("回到星港"))');
    assert.equal(await js('!StarportVoice.recording && previousStream===syntheticStream'), true);
    assert.equal(stats.requests.length, 1);
    assert.deepEqual(browser.errors, []);
  });
