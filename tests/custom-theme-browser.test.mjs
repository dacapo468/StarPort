import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createAccountHub } from '../src/accounts/server.mjs';
import { createHub } from '../src/server.mjs';
import { PROVIDERS } from '../src/providers.mjs';
import { engine } from '../src/themes/engine.mjs';
import { webm } from './fixtures/theme-video.mjs';
import { edge, startEdge, until } from './edge-session.mjs';

const q = JSON.stringify;
const fence = String.fromCharCode(96).repeat(3);
const prose = '我为你做了一套暗色港湾。雾紫是强调色，消息和代码区保留清晰的明度层次。';
const mockReply = prose + '\n\n' + fence + 'starport-theme\n' +
  JSON.stringify({ ...engine.sample(1), name: '暮色港湾' }) + '\n' + fence;
const out = process.env.STARPORT_THEME_SCREENSHOTS && resolve(process.env.STARPORT_THEME_SCREENSHOTS);
const registry = {
  list: async () => [{ ...PROVIDERS.codex, installed: true, loggedIn: true }],
  resolve: () => ({ command: process.execPath, prefixArgs: [] }),
  probe: async () => ({ loggedIn: true }), models: async () => ({ models: [{ id: 'fixture-model', label: 'Codex', displayName: 'Codex', name: 'Codex', inputModalities: ['text'] }] }), record() {}
};

test('two windows, settings samples, real slash turn, mobile downgrade, and narrow studio', { skip: !existsSync(edge), timeout: 90000 }, async t => {
  process.env.STARPORT_MUTE_ALERTS = '1';
  const sandbox = await mkdtemp(join(tmpdir(), 'starport-theme-ui-'));
  if (out) await mkdir(out, { recursive: true });
  const launches = [];
  const streamBody = [];
  const allowFinal = Promise.withResolvers();
  const hub = createHub({
    port: 0, mobilePort: 0, dataDir: join(sandbox, 'data'), registry, firstLanguage: true,
    mobileOptions: { scan: () => ({ lan: [{ name: 'Fixture LAN', ip: '192.168.77.42' }] }), probe: async () => ({}) },
    implementations: { codex: async ({ emit, prompt, images }) => {
      launches.push({ prompt, images });
      emit({ type: 'delta', text: mockReply.slice(0, 66) });
      emit({ type: 'delta', text: mockReply.slice(66) });
      if (launches.length === 1) await allowFinal.promise;
      emit({ type: 'final-answer', text: mockReply });
    } }
  });
  let browser;
  const stream = new AbortController();
  t.after(async () => {
    allowFinal.resolve();
    stream.abort();
    await browser?.close();
    await hub.close();
    await rm(sandbox, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 });
  });
  const port = await hub.listen();
  assert.notEqual(port, 3210);
  const origin = 'http://127.0.0.1:' + port;
  const shot = async (page, filename) => {
    if (out) {
      await page.evaluate('new Promise(resolve => setTimeout(resolve, 420))');
      await page.screenshot(join(out, filename + '.png'));
      t.diagnostic(join(out, filename + '.png'));
    }
  };
  const http = (path, method = 'GET', data, binary) => fetch(origin + '/api/' + path, {
    method, headers: { 'X-Hub-Token': hub.token, 'Content-Type': binary ? 'application/octet-stream' : 'application/json' },
    body: binary || (data === undefined ? undefined : q(data))
  });
  const api = async (...args) => {
    const response = await http(...args);
    const result = await response.json();
    assert.ok(response.ok, JSON.stringify(result));
    return result;
  };
  const start = async (page, url = origin) => {
    await page.viewport(1440, 900);
    await page.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    const navigation = await page.call('Page.navigate', { url });
    assert.equal(navigation.errorText, undefined);
    try {
      await page.wait('document.readyState === "complete" && typeof globalThis.StarportSettings?.open === "function"');
    } catch (error) {
      t.diagnostic(await page.evaluate('location.href + " · " + document.body?.innerText.slice(0, 300)'));
      t.diagnostic(JSON.stringify(page.errors));
      throw error;
    }
    await page.evaluate('applyLanguage("zh")');
  };
  const openSettings = page => page.evaluate('StarportSettings.open("general")');
  const custom = 'document.documentElement.dataset.customTheme';
  const pickCreate = async (page, value) => {
    await page.click('.my-theme-create');
    await page.click('.theme-menu [data-value="' + value + '"]');
  };
  browser = await startEdge(join(sandbox, 'profile'));
  hub.store.setSetting('workbench.firstLanguage', false);
  hub.store.setSetting('workbench.firstTheme', true);
  await start(browser);
  await browser.wait('!!document.querySelector(".first-theme-dialog[open]")');
  assert.equal(await browser.evaluate('document.querySelector(".first-theme-dialog").querySelectorAll("[data-theme-choice]").length'), 4);
  assert.equal(await browser.evaluate('!!document.querySelector(".first-theme-dialog #my-themes")'), false);
  await browser.click('.first-theme-dialog [data-theme-choice="sea"]');
  await browser.wait('!document.querySelector(".first-theme-dialog[open]")');

  await openSettings(browser);
  await browser.wait('!!document.querySelector(".my-theme-create")');
  await browser.click('.my-theme-create');
  assert.deepEqual(await browser.evaluate('[...document.querySelectorAll(".theme-menu button")].map(b => b.textContent)'),
    ['聊天创作', '星夜极光', '雨夜霓虹港', '水墨素笺', '导入主题包']);
  await shot(browser, '01-settings-my-themes');
  await browser.evaluate('document.querySelector("#prompt").value = "Preserve this draft"');
  await browser.click('.theme-menu [data-value="chat"]');
  assert.deepEqual(await browser.evaluate('(() => { const input = document.querySelector("#prompt"); return [input.value, input.selectionStart, document.activeElement === input]; })()'),
    ['/theme Preserve this draft', 7, true]);
  await openSettings(browser);
  await pickCreate(browser, 'chat');
  assert.equal(await browser.evaluate('document.querySelector("#prompt").value'), '/theme Preserve this draft');
  await browser.evaluate('(() => { const input = document.querySelector("#prompt"); input.value = ""; input.dispatchEvent(new Event("input", { bubbles: true })); })()');
  await openSettings(browser);
  await pickCreate(browser, 'sample-0');
  await browser.wait(custom + ' === "preview" && !!document.querySelector("#theme-wallpaper-layer canvas")');
  await shot(browser, '02-studio-dark-aurora');
  assert.equal(await browser.evaluate('(() => { const accent = document.querySelector("#theme-studio .theme-colors label:nth-child(4) input"); accent.value = "#336699"; accent.dispatchEvent(new Event("input")); return document.querySelector("#theme-studio header .theme-swatches i:last-child").style.getPropertyValue("--theme-swatch"); })()'), '#336699');
  assert.equal(await browser.evaluate('localStorage.getItem("starport-custom-theme")'), null);

  const second = await browser.newWindow();
  await start(second);
  assert.equal(await second.evaluate(custom), undefined);
  const save = async theme => api('themes', 'PUT', {
    action: 'save', theme, activate: true, revision: hub.themes.snapshot().revision
  });
  const firstSaved = await save(engine.sample(0));
  await second.wait(custom + ' === ' + q(firstSaved.activeId));
  assert.equal(await browser.evaluate(custom), 'preview');
  assert.equal((await http('themes', 'PUT', { revision: firstSaved.revision - 1, action: 'activate', id: 'light' })).status, 409);
  await browser.evaluate('document.querySelector("#theme-studio header button").click()');
  await browser.wait(custom + ' === ' + q(firstSaved.activeId));
  const pressed = 'JSON.stringify([...document.querySelectorAll("#settings-dialog .theme-card[aria-pressed=true]")].map(b => b.dataset.themeChoice || b.dataset.customThemeId))';
  await openSettings(browser);
  await browser.wait(pressed + ' === ' + q(q([firstSaved.activeId])));
  await browser.click('#settings-dialog [data-theme-choice="sea"]');
  await browser.wait(pressed + ' === ' + q(q(['sea'])), 'a built-in theme takes the mark from a saved one');
  await browser.click('[data-custom-theme-id="' + firstSaved.activeId + '"]');
  await browser.wait(pressed + ' === ' + q(q([firstSaved.activeId])), 'one click applies a saved theme');
  await browser.evaluate('document.querySelector("#settings-dialog").close()');
  assert.ok(await browser.evaluate('localStorage.getItem("starport-custom-theme").length < 6144'));

  const chat = hub.store.newChat({ title: '雨夜里的配色', workspace: sandbox, provider: 'codex', options: { codex: { model: 'fixture-model' } } });
  hub.store.message(chat.id, 'user', 'codex', '这套配色在代码片段里看起来怎么样？', 'complete');
  hub.store.message(chat.id, 'assistant', 'codex', '正文用温和的浅灰，代码区用更深的底色。\n\n' + fence +
    'js\nconst harbor = { light: "violet", motion: "rain" };\nconst ready = harbor.motion === "rain";\n' + fence, 'complete');
  await browser.evaluate('refresh().then(() => openChat(' + q(chat.id) + '))');
  await browser.wait('!!document.querySelector(".message-body pre")');
  await browser.evaluate('StarportTheme.setChatWallpaper(true)');
  await openSettings(browser);
  await pickCreate(browser, 'sample-1');
  await browser.wait(custom + ' === "preview"');
  await shot(browser, '03-studio-rain-neon-chat');
  await browser.evaluate('StarportTheme.setChatWallpaper(false)');
  assert.notEqual(await browser.evaluate('getComputedStyle(document.querySelector("#theme-wallpaper-layer")).display'), 'none');
  assert.equal(await browser.evaluate('document.querySelector("#theme-studio .theme-wallpaper-choice input").checked'), true);
  await browser.click('#theme-studio .theme-wallpaper-choice input');
  await browser.evaluate('document.querySelector("#theme-studio .theme-studio-footer button").click()');
  assert.equal(await browser.evaluate('document.querySelector("#theme-studio .theme-wallpaper-choice input").checked'), false);
  await browser.click('#theme-studio header button');
  assert.equal(await browser.evaluate('getComputedStyle(document.querySelector("#theme-wallpaper-layer")).display'), 'none');
  await browser.evaluate('StarportTheme.setChatWallpaper(true)');
  const image = await readFile(new URL('../public/assets/star-sea.webp', import.meta.url));
  const uploaded = await api('themes/media?type=image', 'POST', undefined, image);
  const light = { ...engine.sample(2), wallpaper: { kind: 'image', asset: uploaded.id, blur: 2, x: 68, y: 52 } };
  const lightSaved = await save(light);
  await browser.wait(custom + ' === ' + q(lightSaved.activeId));
  await browser.wait('document.querySelector("#theme-wallpaper-layer img")?.naturalWidth > 0');
  assert.equal(await browser.evaluate('document.querySelector("#chat-wallpaper-setting").hidden'), false);
  await shot(browser, '04-custom-light-wallpaper');

  const key = (key, options = {}) => browser.evaluate('$("#prompt").dispatchEvent(new KeyboardEvent("keydown", ' +
    q({ key, code: key, bubbles: true, cancelable: true, ...options }) + '))');
  const draft = text => browser.evaluate('$("#prompt").focus();$("#prompt").value=' + q(text) +
    ';$("#prompt").setSelectionRange($("#prompt").value.length,$("#prompt").value.length);$("#prompt").dispatchEvent(new Event("input",{bubbles:true}));true');
  await draft('/th');
  await browser.wait('!!$("#theme-command-picker [role=option]")');
  await shot(browser, '07-slash-completion');
  assert.equal(await key('Enter'), false);
  assert.equal(await browser.evaluate('$("#prompt").value'), '/theme ');
  assert.equal(await key('Enter', { repeat: true }), false);
  await browser.evaluate('$("#prompt").dispatchEvent(new KeyboardEvent("keyup",{key:"Enter"}));true');
  await draft('/tmp/image.png');
  assert.equal(await browser.evaluate('!!$("#theme-command-picker")'), false);
  await draft('/theme ');
  assert.equal((await http('chats/' + chat.id + '/messages', 'POST', { text: '/theme' })).status, 400);
  await browser.evaluate('sendInput().then(() => $("#prompt").value)');
  assert.equal(await browser.evaluate('$("#prompt").value'), '/theme ');
  await draft('');
  const attachment = await api('attachments', 'POST', { name: 'reference.webp', mime: 'image/webp', data: image.toString('base64') });
  const sse = await fetch(origin + '/api/events', { headers: { 'X-Hub-Token': hub.token }, signal: stream.signal });
  assert.ok(sse.ok);
  void (async () => {
    const decoder = new TextDecoder();
    try { for await (const bytes of sse.body) streamBody.push(decoder.decode(bytes, { stream: true })); }
    catch (error) { if (!stream.signal.aborted) throw error; }
  })();
  await browser.evaluate('StarportComposer.attach(' + q(attachment) + '); true');
  await draft('/theme');
  await browser.wait('!!$("#theme-command-picker")');
  assert.equal(await key('Enter'), false);
  await browser.evaluate('$("#prompt").dispatchEvent(new KeyboardEvent("keyup",{key:"Enter"}));true');
  await until(() => launches.length === 1, 'The image-only slash command can be sent with Enter');
  const streamedReplies = () => streamBody.join('').split('\n\n').slice(0, -1)
    .filter(frame => frame.startsWith('event: message\ndata: '))
    .map(frame => JSON.parse(frame.slice('event: message\ndata: '.length)))
    .filter(row => row.chatId === chat.id)
    .flatMap(({ message, patch }) => [message?.content, message?.details?.finalAnswer, patch?.content?.text, patch?.details?.finalAnswer]);
  await until(() => streamedReplies().includes(prose), 'Readable prose streamed');
  assert.doesNotMatch(streamedReplies().join('\n'), /starport-theme|schemaVersion/);
  assert.equal(hub.store.messages(chat.id).at(-1).details.themeProposal, undefined);
  allowFinal.resolve();
  const answer = await until(() => hub.store.messages(chat.id).find(row => row.details.themeProposal), 'Validated theme proposal');
  assert.equal(answer.content, prose);
  assert.equal(answer.details.themeProposal.assistantMessageId, answer.id);
  assert.equal(answer.details.themeProposal.theme.name, '暮色港湾');
  assert.equal(answer.details.themeProposal.theme.description, engine.sample(1).description);
  assert.equal(launches[0].images.length, 0);
  assert.match(launches[0].prompt, /Reference 1 local palette/);
  await browser.wait('$("[data-preview-toggle]")?.getAttribute("aria-pressed") === "true"');
  assert.equal(await browser.evaluate('$(".theme-proposal-stage")'), null);
  assert.equal(await browser.evaluate('getComputedStyle($(".theme-proposal-quickbar button:last-child")).display'), 'none');
  await browser.evaluate('StarportTheme.setChatWallpaper(false)');
  await browser.wait(custom + ' === "preview"');
  await browser.evaluate('newChat()');
  await browser.wait('!state.chat && ' + custom + ' === ' + q(lightSaved.activeId));
  await browser.evaluate('openChat(' + q(chat.id) + ')');
  await browser.wait('$("[data-preview-toggle]")?.getAttribute("aria-pressed") === "false"');
  await browser.click('[data-preview-toggle]');
  await browser.wait(custom + ' === "preview"');
  await browser.evaluate('window.beforeThemeRemoval = state.messages; state.messages = state.messages.filter(row => row.id !== ' + q(answer.id) + '); renderMessages(); true');
  await browser.wait(custom + ' === ' + q(lightSaved.activeId));
  await browser.evaluate('state.messages = window.beforeThemeRemoval; delete window.beforeThemeRemoval; renderMessages(); true');
  await browser.click('[data-preview-toggle]');
  await browser.wait(custom + ' === "preview"');
  assert.notEqual(await browser.evaluate('getComputedStyle($("#theme-wallpaper-layer")).display'), 'none');
  assert.equal(await browser.evaluate('$(".theme-proposal .theme-wallpaper-choice input").checked'), true);
  await browser.wait('$("#toast").hidden');
  await shot(browser, '05-theme-slash-card');
  await browser.evaluate('localStorage.setItem("starport-chat-wallpaper", "on")');
  await browser.click('[data-preview-toggle]');
  assert.equal(await browser.evaluate('document.documentElement.dataset.chatWallpaper'), 'on');
  assert.equal(await browser.evaluate('localStorage.getItem("starport-chat-wallpaper")'), 'on');
  await browser.evaluate('StarportTheme.setChatWallpaper(false)');
  await browser.wait(custom + ' === ' + q(lightSaved.activeId));
  assert.equal(await browser.evaluate('getComputedStyle($("#theme-wallpaper-layer")).display'), 'none');
  const cardChoice = '.theme-proposal .theme-wallpaper-choice input';
  await browser.evaluate('window.themeFetch = fetch; window.fetch = (url, options) => url === "/api/themes" && options?.method === "PUT" ? Promise.resolve(Response.json({error:"fixture conflict"}, {status:409})) : window.themeFetch(url, options); true');
  await browser.click('.theme-proposal .primary-button');
  await browser.wait('$(".theme-proposal .theme-status").textContent === "fixture conflict"');
  assert.equal(await browser.evaluate('document.documentElement.dataset.chatWallpaper'), 'off');
  await browser.evaluate('window.fetch = window.themeFetch; true');
  assert.equal(await browser.evaluate('$(' + q(cardChoice) + ').checked'), true);
  await browser.click(cardChoice);
  await browser.evaluate('applyLanguage("en"); StarportTheme.setChatWallpaper(true)');
  await browser.wait('$(".theme-proposal .theme-wallpaper-choice span").textContent === t("同时在对话中显示壁纸")');
  assert.equal(await browser.evaluate('$(' + q(cardChoice) + ').checked'), false);
  await browser.click('.theme-proposal .primary-button');
  await browser.wait('document.documentElement.dataset.chatWallpaper === "off" && localStorage.getItem("starport-chat-wallpaper") === "off"');
  await browser.wait('$(".theme-proposal .theme-status").dataset.saved === "true"');
  await browser.evaluate('window.fetch = (url, options) => url === "/api/themes" && options?.method === "PUT" ? Promise.resolve(Response.json({error:"fixture save failure"}, {status:500})) : window.themeFetch(url, options); true');
  await browser.click('.theme-proposal .primary-button');
  await browser.wait('$(".theme-proposal .theme-status").textContent === "fixture save failure"');
  assert.equal(await browser.evaluate('$(".theme-proposal .theme-status").hasAttribute("data-saved")'), false);
  await browser.evaluate('window.fetch = window.themeFetch; applyLanguage("zh"); StarportTheme.setChatWallpaper(true)');
  assert.doesNotMatch(await browser.evaluate('document.querySelector("#messages").innerText'), /starport-theme|schemaVersion/);
  assert.equal(await browser.evaluate('document.querySelectorAll("[data-theme-proposal]").length'), 1);

  const message = '[data-message-id="' + answer.id + '"]';
  await browser.evaluate('window.StarportMessageClipboard = { clear() {}, writeText(text) { window.copiedThemeReply = text; return true; } }');
  await browser.click(message + ' .message-copy');
  await browser.wait('window.copiedThemeReply === ' + q(prose));
  for (const format of ['markdown', 'html']) {
    const file = await http('chats/' + chat.id + '/export?format=' + format);
    assert.equal(file.status, 200);
    const output = await file.text();
    assert.ok(output.includes(prose));
    assert.doesNotMatch(output, /starport-theme|schemaVersion/);
  }
  const transfer = await api('chats/' + chat.id + '/export?format=starport');
  const transferredAnswer = transfer.messages.find(row => row.id === answer.id);
  assert.equal(transferredAnswer.details.themeProposal, undefined);
  transferredAnswer.details.themeProposal = answer.details.themeProposal;
  const restored = await api('chat-transfer/import', 'POST', { conversation: transfer, workspace: sandbox });
  assert.equal(hub.store.messages(restored.chatId).some(row => row.details.themeProposal), false);

  await browser.viewport(430, 900, true);
  await openSettings(browser);
  await pickCreate(browser, 'sample-0');
  await browser.wait(custom + ' === "preview"');
  assert.equal(await browser.evaluate('document.documentElement.scrollWidth'), 430);
  assert.equal(await browser.evaluate('document.querySelector("#theme-studio").getBoundingClientRect().width <= 430'), true);
  await browser.wait('$("#toast").hidden');
  await shot(browser, '06-narrow-430');
  await browser.click('#theme-studio .theme-wallpaper-choice input');
  await browser.click('#theme-studio .theme-studio-footer button:nth-child(2)');
  await browser.wait('$("#theme-studio .theme-status").textContent === "已另存"');
  assert.equal(await browser.evaluate('document.documentElement.dataset.chatWallpaper'), 'on');
  await browser.click('#theme-studio .theme-studio-footer .primary-button');
  await browser.wait('$("#theme-studio").hidden && document.documentElement.dataset.chatWallpaper === "off"');

  const queueRequest = {
    text: ['> 引用 `main.tex` 第 2 行', '', fence + 'latex', '\\text{reference}',
      fence, '', '/theme'].join('\n'),
    clientId: 'theme-queued', provider: 'codex', options: { model: 'fixture-model' }
  };
  assert.equal((await http('chats/' + chat.id + '/queue', 'POST', queueRequest)).status, 400);
  await api('chats/' + chat.id + '/queue', 'POST', { ...queueRequest, attachments: [attachment.id] });
  await until(() => hub.store.messages(chat.id).filter(row => row.details.themeProposal).length === 2, 'queued image and LaTeX quote become a separate theme turn');
  assert.match(launches[1].prompt, /Reference 1 local palette/);
  assert.equal(launches[1].images.length, 0);
  await api('chats/' + chat.id + '/messages', 'POST', { text: '引用：/theme 这一行只是引用' });
  await until(() => !hub.runner.active.has(chat.id) && launches.length >= 3, 'quoted turn completes');
  assert.equal(hub.store.messages(chat.id).filter(row => row.details.themeProposal).length, 2);

  await browser.viewport(1440, 900);
  await browser.evaluate('applyLanguage("en")');
  await openSettings(browser);
  assert.doesNotMatch(await browser.evaluate('document.querySelector("#my-themes").innerText.replace(/水墨素笺|星夜极光|雨夜霓虹港|暮色港湾/g, "")'), /[\u3400-\u9fff]/u);
  await pickCreate(browser, 'sample-0');
  assert.equal(await browser.evaluate('document.querySelector("#theme-studio header h2").textContent'), 'Theme studio');
  assert.doesNotMatch(await browser.evaluate('document.querySelector("#theme-studio").innerText'), /[\u3400-\u9fff]/u);
  const chooseLocal = (name, mime, bytes, label) => browser.evaluate(
    '(() => { const original = HTMLInputElement.prototype.click; HTMLInputElement.prototype.click = function () { const transfer = new DataTransfer(); transfer.items.add(new File([Uint8Array.from(atob(' +
    q(bytes.toString('base64')) + '), char => char.charCodeAt(0))], ' + q(name) + ', {type: ' + q(mime) + '})); this.files = transfer.files; this.dispatchEvent(new Event("change")); }; try { Array.from(document.querySelectorAll("button")).find(b => b.offsetWidth && b.textContent === ' + q(label) + ').click(); } finally { HTMLInputElement.prototype.click = original; } })()');
  await chooseLocal('bad.png', 'image/png', Buffer.from('invalid image'), 'Upload image');
  await browser.wait('document.querySelector("#theme-studio .theme-status").textContent === "Could not decode the image."');
  await chooseLocal('animated.webm', 'video/webm', webm, 'Upload video');
  await browser.wait('document.querySelector("#theme-studio select option[value=video]")?.selected');
  await browser.wait('document.querySelector("#theme-wallpaper-layer video")?.poster.includes("/api/themes/media/")');
  assert.ok(await browser.evaluate('Array.from(document.querySelectorAll("#theme-studio button")).some(b => b.textContent === "Choose poster")'));
  await chooseLocal('replacement.webp', 'image/webp', image, 'Choose poster');
  await browser.wait('document.querySelector("#theme-wallpaper-layer video")?.poster.endsWith(' + q(uploaded.id) + ')');
  await browser.click('#theme-studio header button');
  await openSettings(browser);
  await browser.click('.my-theme-create');
  await chooseLocal('bad.zip', 'application/zip', Buffer.from('invalid archive'), 'Import theme pack');
  await browser.wait('document.querySelector("#my-themes .theme-status").textContent === "Invalid Workshop ZIP format."');
  await browser.evaluate('StarportSettings.close?.(); if (document.querySelector("#settings-dialog").open) document.querySelector("#settings-dialog").close(); applyLanguage("zh")');

  const video = await api('themes/media?type=webm&poster=' + uploaded.id, 'POST', undefined, webm);
  const videoTheme = { ...light, wallpaper: { ...light.wallpaper, kind: 'video', asset: video.id, poster: video.poster } };
  const videoSaved = await save(videoTheme);
  await second.wait(custom + ' === ' + q(videoSaved.activeId));
  await second.wait('document.querySelector("#theme-wallpaper-layer video")?.readyState >= 1');
  assert.equal(await second.evaluate('document.querySelector("#theme-wallpaper-layer video").muted'), true);
  await second.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await second.wait('!!document.querySelector("#theme-wallpaper-layer img") && !document.querySelector("#theme-wallpaper-layer video")');
  await second.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  await second.wait('!!document.querySelector("#theme-wallpaper-layer video")');
  await second.evaluate('document.querySelector("#theme-wallpaper-layer video").dispatchEvent(new Event("error"))');
  await second.wait('!!document.querySelector("#theme-wallpaper-layer img") && !document.querySelector("#theme-wallpaper-layer video")');

  await api('mobile/config', 'PATCH', { enabled: true });
  const pair = await api('mobile/pair-code', 'POST', {});
  const remotePort = hub.mobileServer.address().port;
  assert.notEqual(remotePort, 3210);
  const remote = 'http://127.0.0.1:' + remotePort;
  const paired = await fetch(remote + '/api/mobile/pair', { method: 'POST', body: q({ qrSecret: pair.qrSecret }) });
  const { deviceToken } = await paired.json();
  assert.ok(deviceToken);
  await second.call('Network.setCookie', { url: remote, name: 'starport_device', value: deviceToken, httpOnly: true });
  await start(second, remote);
  await second.wait(custom + ' === ' + q(videoSaved.activeId));
  assert.equal(await second.evaluate('!!document.querySelector("#theme-wallpaper-layer img")'), true);
  assert.equal(await second.evaluate('!!document.querySelector("#theme-wallpaper-layer video")'), false);
  await second.evaluate('localStorage.removeItem("starport-custom-theme")');
  await start(second, remote);
  await second.wait(custom + ' === ' + q(videoSaved.activeId));
  const animated = await save(engine.sample(1));
  await second.wait(custom + ' === ' + q(animated.activeId));
  assert.equal(await second.evaluate('!!document.querySelector("#theme-wallpaper-layer :is(canvas,video)")'), false);

  await second.viewport(1200, 820);
  await second.call('Page.navigate', { url: origin + '/world/' });
  await second.wait(custom + ' === ' + q(animated.activeId) + ' && typeof document.querySelector("[data-esc-theme]")?.onclick === "function" && document.querySelector("#world-canvas")?.dataset.ready === "true"');
  const dark = await save(engine.sample(0));
  await second.wait(custom + ' === ' + q(dark.activeId));
  assert.equal(await second.evaluate('document.documentElement.dataset.theme'), 'sea');
  await second.click('[data-esc-theme="sea"]');
  await second.wait('!document.documentElement.dataset.customTheme');
  await second.wait('document.querySelector("[data-esc-theme=sea]").getAttribute("aria-pressed") === "true"');

  await start(second);
  const caption = engine.sample(2);
  const color = engine.resolve(caption).color;
  const nativeBridge = (await readFile(new URL('../scripts/windows/chrome.js', import.meta.url), 'utf8'))
    .replace('/* STARPORT_CONFIG */ null', q({ origins: [origin], title: 'Starport', managed: true }));
  await second.evaluate('window.themeHostMessages = []; window.chrome.webview = { addEventListener() {}, postMessage(event) { window.themeHostMessages.push(event); } }; StarportTheme.preview(' + q(caption) + '); ' + nativeBridge);
  await second.wait('window.themeHostMessages.some(row => row.action === "session")');
  const take = () => second.evaluate('window.themeHostMessages.filter(row => row.action === "session" || row.action === "setTheme")');
  const preview = await take();
  assert.ok(preview.some(row => row.action === 'setTheme' && row.color === color && row.theme === ''));
  assert.ok(preview.every(row => row.theme === ''));
  const committed = await save(caption);
  await second.wait('StarportTheme.activeId === ' + q(committed.activeId));
  assert.equal(await second.evaluate(custom), 'preview');
  await second.evaluate('StarportTheme.cancel()');
  await second.wait('window.themeHostMessages.some(row => row.action === "setTheme" && row.theme === "light" && row.color === ' + q(color) + ')');

  const failures = [...browser.errors, ...second.errors].filter(error => /ReferenceError|TypeError|SyntaxError/.test(error));
  assert.deepEqual(failures, []);
});

test('first theme remains open on both save failures and persists after retry', { skip: !existsSync(edge), timeout: 40000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-first-theme-retry-'));
  const hub = createHub({ port: 0, mobilePort: 0, dataDir: join(dir, 'data'), registry, muteAlerts: true });
  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      await hub.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    }
  });
  const url = 'http://127.0.0.1:' + await hub.listen();
  browser = await startEdge(join(dir, 'profile'));
  const { call, click, evaluate, wait } = browser;
  await call('Page.navigate', { url });
  await wait('!!document.querySelector(".first-theme-dialog:modal")');
  const selector = '.first-theme-dialog [data-theme-choice="light"]';
  await evaluate(`(() => {
    window.themeFailure = 'put';
    window.firstThemePosts = 0;
    const fetchTheme = window.fetch;
    window.fetch = (url, options) => {
      if (url === '/api/themes' && options?.method === 'PUT') {
        if (themeFailure === 'put') return Promise.resolve(Response.json({}, { status: 500 }));
        if (themeFailure === 'malformed') return Promise.resolve(Response.json({ revision: 2, activeId: 'port' }));
      }
      if (url === '/api/workbench/first-theme' && options?.method === 'POST') {
        firstThemePosts++;
        if (themeFailure === 'complete') return Promise.resolve(Response.json({}, { status: 500 }));
      }
      return fetchTheme(url, options);
    };
  })()`);
  for (const [failure, posts] of [['put', 0], ['malformed', 0], ['complete', 1]]) {
    await evaluate('window.themeFailure = ' + q(failure));
    await click(selector);
    await wait(`!document.querySelector('.first-theme-dialog:modal [role=alert]').hidden &&
      !document.querySelector(${q(selector)}).disabled`);
    assert.equal(await evaluate('firstThemePosts'), posts);
    const html = await (await fetch(url)).text();
    assert.match(html, /name="starport-first-theme"/);
  }
  const serverTheme = hub.themes.snapshot().activeId;
  await evaluate(`window.themeFailure = null;
    window.themeToken = document.querySelector('meta[name=hub-token]').content;
    document.querySelector('meta[name=hub-token]').content = '';`);
  await click(selector);
  await wait(`!document.querySelector('.first-theme-dialog:modal [role=alert]').hidden &&
    !document.querySelector(${q(selector)}).disabled`);
  assert.equal(await evaluate('firstThemePosts'), 1);
  assert.equal(hub.themes.snapshot().activeId, serverTheme);
  assert.match(await (await fetch(url)).text(), /name="starport-first-theme"/);
  await evaluate(`document.querySelector('meta[name=hub-token]').content = window.themeToken;`);
  await click(selector);
  await wait('!document.querySelector(".first-theme-dialog")');
  assert.equal(await evaluate('StarportTheme.theme'), 'light');
  await call('Page.reload');
  await wait('typeof state !== "undefined" && state.loaded && StarportTheme.theme === "light"');
  assert.equal(await evaluate('!!document.querySelector(".first-theme-dialog")'), false);
});

test('account center inherits committed theme on a fresh origin with strict CSP', { skip: !existsSync(edge), timeout: 30000 }, async t => {
  const sandbox = await mkdtemp(join(tmpdir(), 'starport-account-theme-'));
  const dataDir = join(sandbox, 'desktop');
  const hub = createHub({ dataDir, port: 0, mobilePort: 0, registry, muteAlerts: true });
  let browser, accounts, isolated;
  t.after(async () => {
    await browser?.close();
    await accounts?.close();
    await isolated?.close();
    await hub.close();
    await rm(sandbox, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 });
  });
  const desktopPort = await hub.listen();
  accounts = createAccountHub({ port: 0, dataDir: join(sandbox, 'accounts'), themeDataDir: dataDir });
  const accountPort = await accounts.listen();
  assert.notEqual(desktopPort, accountPort);
  assert.notEqual(accountPort, 3210);
  const committed = engine.sample(2);
  const cssUrl = accounts.origin() + '/custom-theme.css';
  assert.equal(await (await fetch(cssUrl)).text(), '');
  await hub.themes.update({ action: 'save', revision: hub.themes.snapshot().revision, theme: committed, activate: true });
  const page = await fetch(accounts.origin());
  assert.match(page.headers.get('content-security-policy'), /style-src 'self';/);
  const html = await page.text();
  assert.match(html, /<html data-theme="light" data-custom-theme="account"/);
  assert.doesNotMatch(html, /<style|theme-engine.js|theme.js/);
  const expected = engine.resolve({ ...committed, wallpaper: { kind: 'none' } }).vars['--surface-main'];
  const css = await (await fetch(cssUrl)).text();
  assert.ok(css.includes('--surface-main:' + expected));
  assert.doesNotMatch(css, /url\(|水墨素笺/);
  browser = await startEdge(join(sandbox, 'profile'));
  await browser.call('Page.navigate', { url: accounts.origin() });
  await browser.wait('document.readyState === "complete" && !!document.querySelector("#form")');
  assert.equal(await browser.evaluate('getComputedStyle(document.documentElement).getPropertyValue("--surface-main").trim()'), expected);
  assert.equal(await browser.evaluate('document.documentElement.dataset.customTheme'), 'account');
  assert.equal(await browser.evaluate('localStorage.getItem("starport-custom-theme")'), null);
  const desktop = await browser.newWindow();
  await desktop.call('Page.navigate', { url: 'http://127.0.0.1:' + desktopPort });
  await desktop.wait('document.readyState === "complete" && !!globalThis.StarportTheme');
  await desktop.evaluate('StarportTheme.preview(' + q(engine.sample(1)) + ')');
  assert.equal(await desktop.evaluate('document.documentElement.dataset.customTheme'), 'preview');
  assert.equal(await (await fetch(cssUrl)).text(), css);
  isolated = createAccountHub({ port: 0, dataDir: join(sandbox, 'unshared') });
  await isolated.listen();
  assert.equal(await (await fetch(isolated.origin() + '/custom-theme.css')).text(), '');
  await hub.themes.update({ action: 'activate', revision: hub.themes.snapshot().revision, id: 'deep-space' });
  assert.match(await (await fetch(accounts.origin())).text(), /<html data-theme="deep-space" lang/);
  assert.equal(await (await fetch(cssUrl)).text(), '');
});
