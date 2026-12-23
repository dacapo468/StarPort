import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { PROVIDERS } from '../src/providers.mjs';
import { createHub } from '../src/server.mjs';
import { edge, startEdge } from './edge-session.mjs';

test('portrait viewer and character settings share previews and explicit saves', {
  skip: !existsSync(edge), timeout: 90000
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-gallery-edge-'));
  const hub = createHub({ dataDir: join(dir,'data'), port: 0, mobilePort: 0, muteAlerts: true,
    seedBuiltinWorkbenchCompanions: true,
    registry: { list: async () => Object.values(PROVIDERS).map(p => ({
      ...p, installed:p.id === 'codex', loggedIn:p.id === 'codex', status:p.id === 'codex' ? 'installed' : 'missing'
    })), resolve:() => null, record() {} }
  });
  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      try { await hub.close(); }
      finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
    }
  });
  const origin = 'http://127.0.0.1:' + await hub.listen();
  assert.notEqual(new URL(origin).port, '3210');
  assert.deepEqual((await hub.plugins.queue).failed, []);
  browser = await startEdge(join(dir, 'profile'));
  const { call, click, evaluate, screenshot, viewport, wait, escape } = browser;
  const q = JSON.stringify;
  const viewer = '.companion-media-lightbox[open]';
  const settings = '.companion-settings-dialog[open]';
  const button = '.companion-portrait-open';
  const strip = '.companion-portrait-thumbnail';
  const primary = '.companion-gallery-actions .primary-button';
  const restore = '.companion-gallery-actions .room-text-action';
  const sidebar = '#companion-portrait-img';
  const preview = '.companion-lightbox-img';
  const sample = '.companion-modal-portrait-img';
  const el = selector => 'document.querySelector(' + q(selector) + ')';
  const loaded = (selector, part) => wait(el(selector)+'?.src.includes('+q(part)+') && '+el(selector)+'.naturalWidth > 0');
  const text = selector => evaluate(el(selector) + '.textContent.trim()');
  const actual = () => evaluate('api("/world/companions").then(r=>r.portraitGalleries.default_chatgpt)');
  const frames = () => evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
  const output = process.env.STARPORT_PORTRAIT_SCREENSHOTS;
  async function shot(name) {
    if (!output) return;
    await mkdir(output, {recursive:true});
    await evaluate('Promise.allSettled([...document.querySelectorAll("dialog[open] img")].map(img=>img.decode()))');
    await screenshot(join(resolve(output),name+'.png'));
  }
  async function key(name) {
    for (const type of ['keyDown','keyUp']) await call('Input.dispatchKeyEvent',{type,key:name,code:name});
  }
  async function realClick(selector) {
    const { x, y } = await evaluate('(() => {const node='+el(selector)+'; const r=node.getBoundingClientRect();' +
      'const x=r.x+r.width/2,y=r.y+r.height/2; if(!node.contains(document.elementFromPoint(x,y))) throw Error("target obscured: "+node.className); return {x,y};})()');
    for (const type of ['mousePressed','mouseReleased']) await call('Input.dispatchMouseEvent',{type,x,y,button:'left',clickCount:1});
  }
  async function openAppearance() {
    await click('#companion-pack-btn');
    await wait('!!' + el(settings+' '+strip));
  }
  async function uploadDraft() {
    const input = '.companion-settings-portrait-choices + input[type=file]';
    await evaluate('(async()=>{ const input='+el(input)+'; const transfer=new DataTransfer();' +
      'const image=await fetch("/world/companion-avatars/claude.png").then(r=>r.blob());' +
      'transfer.items.add(new File([image],"custom.png",{type:"image/png"})); input.files=transfer.files;' +
      'input.dispatchEvent(new Event("change",{bubbles:true})); })()');
    await loaded(sample,'blob:');
  }

  await viewport(1280,688);
  await call('Page.navigate',{url:origin});
  await wait('!!'+el('.first-theme-dialog[open]'));
  await click('.first-theme-dialog [data-theme-choice="deep-space"]');
  await wait('!!globalThis.StarportAgentsRoom?.worldMeta.portraitGalleries?.default_chatgpt && globalThis.StarportWorkflows?.status === "ready"');
  await evaluate('applyLanguage("zh")');
  await frames();
  await evaluate('StarportAgentsRoom.selectCompanion(StarportWorkflows.companion("default_chatgpt"))');
  await loaded(sidebar,'chatgpt-winter.png');
  await frames();
  assert.ok(await evaluate(el('#companion-pack-btn')+'.getBoundingClientRect().bottom <= '+el('#features-body')+'.getBoundingClientRect().bottom+1'));
  assert.equal(await text('#companion-portrait-stage a'), '原画 · ZipZipPipe');
  assert.equal(await evaluate(el('#companion-portrait-stage a')+'.href'),'https://www.bilibili.com/opus/1277922799777742855');
  await evaluate(el('#companion-portrait-stage a')+'.addEventListener("click",e=>{ e.preventDefault(); window.clickedCredit=true; },{once:true})');
  await realClick('#companion-portrait-stage a');
  assert.equal(await evaluate('window.clickedCredit && !'+el(viewer)), true);
  await shot('sidebar');
  await realClick(button);
  await loaded(preview,'chatgpt-winter.png');
  assert.equal(await evaluate(el(restore)+'.hidden'),true);
  assert.equal(await text(primary), '当前立绘');
  assert.equal(await evaluate(el(primary)+'.disabled'), true);
  assert.equal(await evaluate(el(viewer)+'.querySelectorAll(".companion-portrait-thumbnail").length'),4);
  await key('ArrowLeft');
  await loaded(preview,'chatgpt-apprentice-chibi.png');
  assert.equal(await text('.companion-gallery-caption a'),'原画 · ApprenTice');
  assert.match(await evaluate(el('.companion-gallery-caption a')+'.href'),/ChatGPT-Chibi\.png$/);
  await key('ArrowRight');
  await loaded(preview,'chatgpt-winter.png');
  await shot('preview');
  await click(viewer+' '+strip+':nth-child(3)');
  await loaded(preview,'chatgpt-apprentice-girl.png');
  await loaded(sidebar,'chatgpt-winter.png');
  assert.equal((await actual()).explicit,null);
  await escape();
  await wait('!'+el(viewer));
  await realClick(button);
  await loaded(preview,'chatgpt-winter.png');
  await click(viewer+' '+strip+':nth-child(2)');
  await realClick(primary);
  await loaded(sidebar,'/companion-portraits/chatgpt.png');
  await wait('!'+el(restore)+'.hidden');
  assert.equal((await actual()).explicit,'builtin:chatgpt.png');
  await escape();
  await openAppearance();
  await loaded(sample,'/companion-portraits/chatgpt.png');
  await click(settings+' '+strip+':last-child');
  await loaded(sample,'chatgpt-apprentice-chibi.png');
  await loaded(sidebar,'/companion-portraits/chatgpt.png');
  await shot('settings');
  await uploadDraft();
  await escape();
  await wait('!'+el(settings));
  assert.equal((await actual()).items.length,4);
  await openAppearance();
  await uploadDraft();
  await click(settings+' button[type=submit]');
  await wait('!'+el(settings));
  await loaded(sidebar,'companion=default_chatgpt');
  assert.equal((await actual()).items.length,5);
  await click(button);
  await loaded(preview,'companion=default_chatgpt');
  assert.equal(await evaluate('!!'+el('.companion-gallery-caption a')),false);
  await click(restore);
  await loaded(sidebar,'chatgpt-winter.png');
  await wait(el(restore)+'.hidden');
  await escape();
  await openAppearance();
  await click(settings+' '+strip+':nth-child(3)');
  await click(settings+' button[type=submit]');
  await wait('!'+el(settings));
  await loaded(sidebar,'chatgpt-apprentice-girl.png');
  await evaluate('window.beforePortraitReload = true');
  await call('Page.reload');
  await wait('!window.beforePortraitReload && !!globalThis.StarportAgentsRoom?.worldMeta.portraitGalleries?.default_chatgpt && globalThis.StarportWorkflows?.status === "ready"');
  assert.equal((await actual()).explicit,'builtin:chatgpt-apprentice-girl.png');
  await evaluate('StarportAgentsRoom.selectCompanion(StarportWorkflows.companion("default_chatgpt"))');
  await loaded(sidebar,'chatgpt-apprentice-girl.png');
  await openAppearance();
  await click('.companion-settings-portrait-choices .room-text-action');
  await loaded(sample,'chatgpt-winter.png');
  await click(settings+' button[type=submit]');
  await wait('!'+el(settings));
  await loaded(sidebar,'chatgpt-winter.png');
  assert.equal((await actual()).explicit,null);

  // The viewer uploads a picture and applies it at once. The file name has characters the
  // server refuses and an extension that does not match the content.
  const add = '.companion-gallery-upload';
  const pick = (source, name) => evaluate('(async()=>{ const input='+el(viewer+' input[type=file]')+'; const transfer=new DataTransfer();' +
    'const body='+source+'; transfer.items.add(new File([body],'+q(name)+')); input.files=transfer.files;' +
    'input.dispatchEvent(new Event("change",{bubbles:true})); })()');
  await click(button);
  await loaded(preview,'chatgpt-winter.png');
  assert.equal(await text(add),'上传立绘图片…');
  await pick('new Blob(["not an image"])','broken.png');
  await wait(el('.companion-gallery-actions [role=status]')+'.textContent.includes("不是有效的")');
  assert.equal((await actual()).explicit,null);
  await pick('await fetch("/world/companion-avatars/deepseek.png").then(r=>r.blob())','星港の立绘＋1.jfif');
  await loaded(sidebar,'companion=default_chatgpt');
  await loaded(preview,'companion=default_chatgpt');
  assert.equal(await text('.companion-gallery-actions [role=status]'),'');
  assert.equal(await text('.companion-gallery-caption'),'星港立绘1');
  assert.equal(await text(primary),'当前立绘');
  assert.equal(await evaluate(el(add)+'.disabled'),false);
  assert.equal((await actual()).items.length,6);
  await shot('viewer-uploaded');

  // Only uploads have a delete button, and declining the question keeps the picture.
  const remove = ' .sp-removable-x';
  const answer = value => evaluate('window.confirm = text => { window.lastQuestion = text; return '+value+'; }; true');
  const custom = async () => (await actual()).items.filter(item => item.id.startsWith('custom:')).length;
  const count = selector => evaluate('document.querySelectorAll('+q(selector)+').length');
  const hover = async selector => {
    const { x, y } = await evaluate('(()=>{const r='+el(selector)+'.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()');
    await call('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
    await wait('getComputedStyle('+el(selector)+').opacity === "1"');
  };
  assert.equal(await count(viewer+remove), 2);
  await answer(false);
  await click(viewer+' .sp-removable:last-child'+remove);
  assert.match(await evaluate('window.lastQuestion'), /星港立绘1/);
  assert.equal(await custom(), 2);
  await answer(true);
  await hover(viewer+' .sp-removable:last-child'+remove);
  await shot('viewer-delete');
  await realClick(viewer+' .sp-removable:last-child'+remove);
  await loaded(sidebar,'chatgpt-winter.png');
  await loaded(preview,'chatgpt-winter.png');
  assert.equal(await count(viewer+remove), 1);
  assert.equal(await text(primary),'当前立绘');
  assert.equal(await custom(), 1);
  // Deleting another picture leaves the one being looked at.
  await click(viewer+' '+strip+':nth-child(3)');
  await loaded(preview,'chatgpt-apprentice-girl.png');
  await click(viewer+remove);
  await wait('!'+el(viewer+remove));
  await loaded(preview,'chatgpt-apprentice-girl.png');
  assert.equal(await custom(), 0);
  await escape();

  // Companion settings: an unsaved upload goes without a question, a saved one asks first.
  await openAppearance();
  assert.equal(await count(settings+remove), 0);
  await uploadDraft();
  await evaluate('window.lastQuestion = null');
  await click(settings+' .companion-settings-portrait-choices'+remove);
  await loaded(sample,'chatgpt-winter.png');
  assert.equal(await evaluate('window.lastQuestion'), null);
  await uploadDraft();
  await click(settings+' button[type=submit]');
  await wait('!'+el(settings));
  await loaded(sidebar,'companion=default_chatgpt');
  await openAppearance();
  await click(settings+' .companion-settings-portrait-choices'+remove);
  await loaded(sample,'chatgpt-winter.png');
  await loaded(sidebar,'chatgpt-winter.png');
  assert.equal(await custom(), 0);

  // Avatars: upload, save, then delete the one in use.
  const face = settings+' .companion-avatar-preview-host img';
  const uploadAvatar = async () => {
    await evaluate('(async()=>{ const input='+el('.companion-avatar-controls input[type=file]')+'; const transfer=new DataTransfer();' +
      'const image=await fetch("/world/companion-avatars/claude.png").then(r=>r.blob());' +
      'transfer.items.add(new File([image],"face.png",{type:"image/png"})); input.files=transfer.files;' +
      'input.dispatchEvent(new Event("change",{bubbles:true})); })()');
    await loaded(face,'name=face_');
  };
  await evaluate(el(settings+' .companion-avatar-library')+'.open = true');
  assert.equal(await count(settings+remove), 0);
  await uploadAvatar();
  assert.equal(await count(settings+' .companion-avatar-options'+remove), 1);
  await hover(settings+' .companion-avatar-options'+remove);
  await shot('settings-avatar-delete');
  await click(settings+' button[type=submit]');
  await wait('!'+el(settings));
  const savedFace = () => hub.workflows.companion('default_chatgpt').avatarImage;
  assert.match(savedFace(), /^face_/);
  await openAppearance();
  await evaluate(el(settings+' .companion-avatar-library')+'.open = true');
  await click(settings+' .companion-avatar-options'+remove);
  await loaded(face,'name=chatgpt.png');
  assert.equal(savedFace(), 'chatgpt.png');
  assert.equal(await count(settings+remove), 0);
  await escape();
  await wait('!'+el(settings));

  // The user's own avatar.
  const picker = '#user-avatar-picker-dialog[open]';
  const pickOwn = '(async()=>{ const input='+el('#profile-avatar-file')+'; const transfer=new DataTransfer();' +
    'const image=await fetch("/world/companion-avatars/kimi.png").then(r=>r.blob());' +
    'transfer.items.add(new File([image],"me.png",{type:"image/png"})); input.files=transfer.files;' +
    'input.dispatchEvent(new Event("change",{bubbles:true})); })()';
  const openPicker = async () => { await click('#profile-choose-avatar'); await wait('!!'+el(picker)); };
  await evaluate('StarportUserProfile.open()');
  await wait('!'+el('#profile-choose-avatar')+'.disabled');
  await openPicker();
  assert.equal(await count(picker+remove), 0);
  await evaluate(pickOwn);
  await loaded('#profile-preview','blob:');
  await evaluate('window.lastQuestion = null');
  await openPicker();
  await click(picker+remove);
  await wait(el('#profile-preview')+'.src.includes("navigator-male")');
  assert.equal(await evaluate('window.lastQuestion'), null);
  await evaluate(pickOwn);
  await loaded('#profile-preview','blob:');
  await click('#profile-save');
  await wait('!'+el('#user-profile-dialog')+'.open');
  await evaluate('StarportUserProfile.open()');
  await wait('!'+el('#profile-choose-avatar')+'.disabled');
  await loaded('#profile-preview','blob:');
  await evaluate(el('#profile-input')+'.value = "Nova"');
  await openPicker();
  await hover(picker+remove);
  await shot('user-avatar-delete');
  await click(picker+remove);
  await wait('!'+el(picker+remove));
  await wait(el('#user-profile-avatar')+'.src.includes("navigator-male")');
  assert.equal((await evaluate('api("/user-profile")')).avatarUrl, '');
  await escape();
  await wait('!'+el(picker));
  assert.equal(await evaluate(el('#profile-input')+'.value'), 'Nova');
  await click('#profile-save');
  await wait(el('#user-profile-name')+'.textContent === "Nova"');
  await wait('!'+el('#user-profile-dialog')+'.open');

  await evaluate('StarportAgentsRoom.selectCompanion(StarportWorkflows.companion("default_glm"))');
  await loaded(sidebar,'glm-winter.png');
  await click(button);
  await loaded(preview,'glm-winter.png');
  assert.equal(await evaluate(el(viewer)+'.querySelectorAll(".companion-portrait-thumbnail").length'),6);
  await key('ArrowLeft');
  await loaded(preview,'glm-apprentice-fox-chibi.png');
  for (const [theme,lang,width,height] of [['deep-space','zh',1440,900],['light','en',320,700],['sea','zh',390,850],['port','en',870,540]]) {
    await viewport(width,height);
    await evaluate('applyLanguage('+q(lang)+')');
    assert.equal(await evaluate('StarportTheme.set('+q(theme)+')'), true);
    await frames();
    await key('ArrowRight');
    await loaded(preview,'glm-winter.png');
    await key('ArrowLeft');
    await loaded(preview,'glm-apprentice-fox-chibi.png');
    await shot('viewer-'+theme+'-'+lang+'-'+width);
    const toggle = '.portrait-backdrop-toggle';
    const stage = '.companion-lightbox-stage';
    const backdrop = theme === 'light' ? 'Dark backdrop' : lang === 'zh' ? '浅色衬底' : 'Light backdrop';
    assert.equal(await evaluate(el(toggle)+'.title'), backdrop);
    await realClick(toggle);
    assert.equal(await evaluate(el(stage)+'.classList.contains("contrast-backdrop")'),true);
    assert.notEqual(await evaluate(el(toggle)+'.title'), backdrop);
    await realClick(toggle);
    assert.equal(await evaluate(el(stage)+'.classList.contains("contrast-backdrop")'),false);
    assert.equal(await evaluate(el(toggle)+'.title'), backdrop);
    assert.equal(await text('.companion-lightbox-titles h2'),lang === 'en' ? 'GLM · Portrait preview' : 'GLM · 立绘预览');
    assert.equal(await text(viewer+' '+strip+':last-child'),lang === 'en' ? 'Fox & Fan Chibi' : '狐耳折扇 Q版');
    assert.ok(await evaluate('Math.abs('+el(viewer+' .sp-close')+'.getBoundingClientRect().y - '+el('.companion-lightbox-titles')+'.getBoundingClientRect().y) < 28'));
    assert.ok(await evaluate('(() => { const d='+el(viewer)+'; const s=d.querySelector(".companion-portrait-thumbnails").getBoundingClientRect();' +
      'const target=d.querySelector("[aria-pressed=true]").getBoundingClientRect(); return d.scrollWidth<=d.clientWidth+1 && target.left>=s.left-1 && target.right<=s.right+1 && '+
      el(primary)+'.getBoundingClientRect().bottom<=innerHeight; })()'),theme);
  }
  await escape();
  await openAppearance();
  for (const width of [1440,390,320]) {
    await viewport(width,800);
    await frames();
    await shot('settings-en-'+width);
    assert.equal(await evaluate(el(settings)+'.scrollWidth <= '+el(settings)+'.clientWidth+1'),true);
  }
  // Simulate a transport whose response arrives after cancellation. A and B
  // must never replace C, even if their responses still contain valid images.
  const race = await evaluate(`(async () => {
    const nativeFetch = window.fetch;
    const preview = StarportWorkshopPortrait.viewer();
    const image = new Image(), status = document.createElement('span');
    const blob = await nativeFetch('/world/companion-avatars/claude.png').then(r => r.blob());
    const calls = new Map();
    const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
    const until = async check => {
      for (let i = 0; i < 100; i++) {
        if (check()) return;
        await delay(20);
      }
      throw Error('preview request did not settle');
    };
    window.fetch = (url, options) => url.endsWith('/preview') ? new Promise(resolve => {
      calls.set(url.split('/').at(-2), { resolve, signal: options.signal });
    }) : nativeFetch(url, options);
    try {
      for (const packageId of ['race-a', 'race-b', 'race-c']) {
        preview.show({ packageId }, image, status);
        await until(() => calls.has(packageId));
      }
      calls.get('race-c').resolve(new Response(blob));
      await until(() => image.src.startsWith('blob:'));
      const winner = image.src;
      for (const id of ['race-b', 'race-a']) calls.get(id).resolve(new Response(blob));
      await delay(30);
      const unchanged = image.src === winner;
      preview.reset();
      const revoked = await nativeFetch(winner).then(() => false, () => true);
      return { unchanged, revoked, abandoned: ['race-a', 'race-b'].every(id => calls.get(id).signal.aborted) };
    } finally {
      preview.reset();
      window.fetch = nativeFetch;
    }
  })()`);
  assert.deepEqual(race, { unchanged: true, revoked: true, abandoned: true });
  assert.deepEqual(browser.errors,[]);
});
