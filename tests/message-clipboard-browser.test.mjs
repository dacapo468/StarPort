import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub } from '../src/server.mjs';
import { ClipboardActions } from '../src/clipboard.mjs';
import { PROVIDERS } from '../src/providers.mjs';
import { edge, startEdge } from './edge-session.mjs';

const png='iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAEUlEQVR4nGP8zwACTGASRgEAFEABBVDVLjgAAAAASUVORK5CYII=';
const key='starport-message-clipboard';
const js=JSON.stringify;

// Provide the clipboard at the browser boundary. No browser or Windows clipboard write
// escapes this fixture. InsertText models the default behavior of an uncanceled paste.
const clipboardFixture = `(() => {
  window.systemClipboard={text:'',formats:[]};
  Object.defineProperty(navigator,'clipboard',{value:{
    writeText:async text=>{systemClipboard={text,formats:['text/plain']};},
    write:async items=>{
      const formats=items[0].types;
      const read=async type=>formats.includes(type)?(await items[0].getType(type)).text():'';
      systemClipboard={text:await read('text/plain'),html:await read('text/html'),formats,
        blob:formats.includes('image/png')?await items[0].getType('image/png'):null};
    }
  }});
  window.clipEntry=()=>JSON.parse(localStorage.getItem(${js(key)}));
  window.pasteInto=(selector,text='',filename='',fromBrowser=false,html=systemClipboard.html)=>{
    const area=document.querySelector(selector),data=new DataTransfer();
    if(text)data.setData('text/plain',text);
    if(html)data.setData('text/html',html);
    if(filename){
      const blob=fromBrowser?systemClipboard.blob:Uint8Array.from(atob(${js(png)}),c=>c.charCodeAt(0));
      data.items.add(new File([blob],filename,{type:'image/png'}));
    }
    area.focus();
    const allowed=area.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
    if(allowed&&text)document.execCommand('insertText',false,text);
    return allowed;
  };
})()`;

test('Edge copies queue entries and unsaved drafts into both Starport editors', {skip:!existsSync(edge),timeout:65000}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),'starport-queue-clipboard-'));
  const writes=[];
  const nativeClipboard=new ClipboardActions();
  const hub=createHub({port:0,dataDir:join(dir,'data'),muteAlerts:true,clipboardActions:{
    async writeFiles(paths){writes.push(paths);return {sequence:await nativeClipboard.sequence()};},
    async sequence(){return nativeClipboard.sequence();}
  },registry:{list:async()=>[{...PROVIDERS.codex,installed:true}],models:async()=>({models:[]}),
    resolve:()=>({command:process.execPath}),probe:async()=>({loggedIn:true}),record(){}}});
  let browser;
  t.after(async()=>{await browser?.close();await hub.close();await rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:200});});
  const origin='http://127.0.0.1:'+await hub.listen();
  const {store,attachments}=hub;
  store.setSetting('workbench.firstTheme',false);
  const chat=store.newChat({options:{codex:{model:'fixture-model'}},provider:'codex',workspace:dir,title:'Queue copy'});
  const rows=await Promise.all([
    attachments.upload({name:'one.png',data:png}),
    attachments.upload({name:'two.png',data:png,kind:'sketch'}),
    attachments.upload({name:'note.txt',data:'aGk='})
  ]);
  rows.push(attachments.web({title:'Web',url:'https://example.org/',text:'Snapshot'}));
  const ids=rows.map(row=>row.id);
  const source=store.queue.add(chat.id,{clientId:'source',text:'Copy the whole entry',attachments:rows,options:{model:'fixture'}});
  const empty=store.queue.add(chat.id,{clientId:'empty',text:'请查看这些附件。',attachments:rows.slice(0,3)});
  const dest=store.queue.add(chat.id,{clientId:'destination',text:'Destination '});
  store.queue.hold(chat.id,'等待测试');

  browser=await startEdge(join(dir,'edge'));
  const {evaluate,wait,call}=browser;
  await call('Browser.grantPermissions',{origin,permissions:['clipboardReadWrite','clipboardSanitizedWrite']});
  await call('Emulation.setFocusEmulationEnabled',{enabled:true});
  await call('Page.navigate',{url:origin});
  await call('Page.bringToFront');
  await wait('typeof state!=="undefined" && state.loaded');
  await evaluate('openChat('+js(chat.id)+')');
  await wait("document.querySelectorAll('.queue-item').length===3");
  const selector=row=>'[data-queue-id="'+row.id+'"]';
  const action=(row,label)=>evaluate(`[...document.querySelector(${js(selector(row))}).querySelectorAll('button')].find(button=>button.textContent===t(${js(label)}))?.onclick()`);
  const copy=async(row,text)=>{
    await action(row,'复制');
    assert.equal(await evaluate('navigator.clipboard.readText()'),text);
  };
  const paste=async where=>{
    await evaluate('document.querySelector('+js(where)+').focus()');
    for(const type of ['keyDown','keyUp'])await call('Input.dispatchKeyEvent',
      {type,key:'v',code:'KeyV',windowsVirtualKeyCode:86,modifiers:2});
  };
  const clearPrompt=()=>evaluate("StarportComposer.consume(StarportComposer.ids(),draftKey());$('#prompt').value=''");
  const assertIds=expected=>wait('JSON.stringify(StarportComposer.ids())==='+js(js(expected)));
  const editor=selector(dest)+' textarea';
  await copy(source,source.content);
  assert.deepEqual((await evaluate('navigator.clipboard.read().then(items=>items.flatMap(item=>item.types))')).sort(),['text/html','text/plain']);
  assert.equal(await evaluate("$('#prompt').disabled"),false);
  await paste('#prompt');
  await assertIds(ids);
  assert.equal(await evaluate("$('#prompt').value"),source.content);

  await action(dest,'修改');
  await wait('!!document.querySelector('+js(editor)+')');
  await evaluate('document.querySelector('+js(editor)+').setSelectionRange(12,12)');
  await paste(editor);
  await wait('document.querySelectorAll('+js(selector(dest)+' .attachment-chip')+').length===4');
  await action(dest,'复制');
  assert.equal(await evaluate('navigator.clipboard.readText()'),'Destination '+source.content);
  await action(dest,'保存');
  assert.deepEqual(store.queue.get(chat.id,dest.id).details.attachments.map(row=>row.id),ids);
  assert.equal(store.queue.get(chat.id,dest.id).details.options?.model||'','');

  await clearPrompt();
  await action(empty,'复制');
  assert.equal(await evaluate('JSON.parse(localStorage.getItem('+js(key)+')).nativeMode'),'windows');
  assert.deepEqual(writes.at(-1),rows.slice(0,3).map(row=>row.path));
  // The native file write is stubbed so the host clipboard never contains test files.
  assert.equal(await evaluate(`$('#prompt').dispatchEvent(new ClipboardEvent('paste',{
    clipboardData:new DataTransfer(),bubbles:true,cancelable:true}))`),false);
  await assertIds(ids.slice(0,3));
  assert.equal(await evaluate("$('#prompt').value"),'');
  await clearPrompt();
  await copy(source,source.content);
  await evaluate('navigator.clipboard.writeText("External text")');
  await paste('#prompt');
  await wait("$('#prompt').value==='External text'");
  assert.deepEqual(await evaluate('StarportComposer.ids()'),[]);

  await clearPrompt();
  await copy(source,source.content);
  // Simulate a clipboard write outside Starport's copy handler with identical text.
  await evaluate('navigator.clipboard.writeText('+js(source.content)+')');
  await paste('#prompt');
  await wait("$('#prompt').value==="+js(source.content)+" && !StarportComposer.busy");
  assert.deepEqual(await evaluate('StarportComposer.ids()'),[]);
});

test('Edge restores copied message attachments across editors, projects and windows', {skip:!existsSync(edge),timeout:95000}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),'starport-clipboard-edge-'));
  let sequence=10;const writes=[];
  const hub=createHub({port:0,dataDir:join(dir,'data'),clipboardActions:{
    async writeFiles(paths,image){writes.push({paths,image});return {sequence:++sequence,hasImage:!!image};},
    async sequence(){return sequence;}
  },registry:{list:async()=>[{...PROVIDERS.codex,installed:true}],resolve:()=>({command:process.execPath}),
    probe:async()=>({nativeAutoReview:true}),models:async()=>({models:[]}),record(){}},
  implementations:{codex:async({emit})=>emit({type:'final-answer',text:'Edited answer'})}});
  let browser;
  t.after(async()=>{await browser?.close();await hub.close();await rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:200});});
  const origin='http://127.0.0.1:'+await hub.listen();
  assert.notEqual(hub.server.address().port,3210);
  t.diagnostic('Isolated Edge origin '+origin);
  const {store,attachments}=hub;
  const project=store.workbench.create({name:'Source project',workspace:dir});
  const otherProject=store.workbench.create({name:'Destination project',workspace:dir});
  const makeChat=(group,title)=>store.newChat({options:{codex:{model:'fixture-model'}},project_id:group.id,project_bound:1,world_visible:0,workspace:dir,provider:'codex',title});
  const source=makeChat(project,'Clipboard source'), dest=makeChat(otherProject,'Clipboard destination');
  const edited=makeChat(otherProject,'Edit test');
  const plainEdit=store.message(edited.id,'user','codex','Existing text');
  await mkdir(join(dir,'Folder 零'));
  const rows=[
    await attachments.upload({name:'picture.png',data:png}),
    await attachments.upload({name:'sketch.png',data:png,kind:'sketch'}),
    await attachments.upload({name:'note.txt',data:'aGk='}),
    await attachments.folder(join(dir,'Folder 零')),
    attachments.web({title:'Web',url:'https://example.org/',text:'Page'})
  ];
  const ids=rows.map(row=>row.id);
  const originalText='First line\r\nSecond line';
  const original=store.message(source.id,'user','codex',originalText,'complete',{attachments:rows});
  const empty=store.message(source.id,'user','codex','','complete',{attachments:[rows[0],rows[3]]});
  const placeholder=store.message(source.id,'user','codex','请查看这些附件。','complete',{attachments:[rows[3]]});
  const imageOnly=store.message(source.id,'user','codex','Please review these attachments.','complete',{attachments:[rows[0]]});
  const webOnly=store.message(source.id,'user','codex','','complete',{attachments:[rows[4]]});
  const noAttachments=store.message(source.id,'user','codex','Ordinary user text');
  const dispatch=store.message(source.id,'user','codex','Full dispatch prompt','complete',{
    dispatchStep:{cardId:original.id,task:'Task assigned to the main model'},attachments:[rows[0]]
  });
  const assistant=store.message(source.id,'assistant','codex','Reply with code\n\n```js\n1 + 2\n```');
  const queued=store.queue.add(dest.id,{text:'Queued ',clientId:'clipboard-queue-test'});
  store.queue.hold(dest.id,'Waiting for test');

  browser=await startEdge(join(dir,'edge'));
  const {evaluate,wait,click}=browser;
  await browser.viewport(1280,850);
  await browser.call('Page.addScriptToEvaluateOnNewDocument',{source:clipboardFixture});
  await browser.call('Page.navigate',{url:origin});
  await wait('document.readyState==="complete" && state.chats.length');
  const open=chat=>evaluate('openChat('+js(chat.id)+')');
  const selector=(msg,button='.message-copy')=>'[data-message-id="'+msg.id+'"] '+button;
  async function copy(msg) {
    await evaluate('document.querySelector('+js(selector(msg))+').onclick()');
    assert.equal(await evaluate('document.querySelector('+js(selector(msg))+').dataset.state'),'done');
  }
  const paste=(selector,text='',file='',fromBrowser=false)=>evaluate('pasteInto('+[selector,text,file,fromBrowser].map(js).join(',')+')');
  const awaitIds=expected=>wait('JSON.stringify(StarportComposer.ids())==='+js(js(expected)));
  const clearPrompt=()=>evaluate("StarportComposer.consume(StarportComposer.ids(),draftKey());$('#prompt').value='';$('#prompt').dispatchEvent(new Event('input'))");
  const count=()=>store.db.prepare('SELECT count(*) AS total FROM attachments').get().total;
  const normalized=originalText.replace('\r\n','\n');
  const initial=count();

  await t.test('mixed copy writes plain text and restores the same IDs in a new conversation and another window',async()=>{
    await open(source);await copy(original);
    assert.deepEqual(await evaluate('systemClipboard.formats'),['text/plain','text/html']);
    assert.equal(await evaluate('systemClipboard.text'),originalText);
    assert.equal(await evaluate('clipEntry().textNormalized'),normalized);
    assert.equal(writes.length,0);
    await evaluate('newChat()');await wait('!state.chat');
    await evaluate("$('#prompt').value='before after';$('#prompt').focus();$('#prompt').setSelectionRange(7,7)");
    assert.equal(await paste('#prompt',originalText),true);
    await awaitIds(ids);
    assert.equal(await evaluate("$('#prompt').value"),'before '+normalized+'after');
    assert.equal(await evaluate("document.execCommand('undo');$('#prompt').value"),'before after');
    const second=await browser.newWindow();
    await second.call('Page.addScriptToEvaluateOnNewDocument',{source:clipboardFixture});
    await second.call('Page.navigate',{url:origin});
    await second.wait('document.readyState==="complete" && state.chats.length');
    await second.evaluate('openChat('+js(dest.id)+')');
    const html=await evaluate('systemClipboard.html');
    assert.equal(await second.evaluate('pasteInto('+['#prompt',normalized,'',false,html].map(js).join(',')+')'),true);
    await second.wait('JSON.stringify(StarportComposer.ids())==='+js(js(ids)));
    assert.equal(await second.evaluate('document.querySelector("#prompt").value'),normalized);
    assert.equal(count(),initial);
    assert.deepEqual(second.errors,[]);
  });

  await t.test('a new Windows clipboard sequence invalidates a matching HTML marker',async()=>{
    await open(source);await copy(original);await open(dest);await clearPrompt();
    sequence++;
    await paste('#prompt',normalized);
    await wait('clipEntry()===null && !StarportComposer.busy');
    assert.equal(await evaluate("$('#prompt').value"),normalized);
    assert.deepEqual(await evaluate('StarportComposer.ids()'),[]);
  });

  await t.test('foreign clipboard text and screenshots never restore old attachments',async()=>{
    await open(source);await copy(original);await open(dest);await clearPrompt();
    assert.equal(await paste('#prompt','External text'),true);
    assert.equal(await evaluate("$('#prompt').value"),'External text');
    assert.equal(await evaluate('clipEntry()'),null);
    await open(source);await copy(original);await open(dest);await clearPrompt();
    assert.equal(await paste('#prompt','','fresh.png'),false);
    await wait("StarportComposer.readAttachments()[0]?.name==='fresh.png'");
    assert.equal(await evaluate('clipEntry()'),null);
    assert.equal(count(),initial+1);
  });

  await t.test('mobile clipboard restores attachments only with the original HTML marker',async()=>{
    await evaluate("document.head.append(el('meta',{name:'starport-mobile-channel',content:'1'}))");
    try {
      await open(source);await copy(original);await open(dest);await clearPrompt();
      await paste('#prompt',normalized);
      await awaitIds(ids);
      assert.equal(await evaluate('systemClipboard.text'),originalText);
      await clearPrompt();
      await evaluate('navigator.clipboard.writeText('+js(originalText)+')');
      await paste('#prompt',normalized);
      await wait('!StarportComposer.busy');
      assert.equal(await evaluate("$('#prompt').value"),normalized);
      assert.deepEqual(await evaluate('StarportComposer.ids()'),[]);
    } finally {
      await evaluate("document.querySelector('meta[name=starport-mobile-channel]').remove()");
    }
  });

  await t.test('pure attachments use native sequence or browser and text fallbacks',async()=>{
    await open(source);await copy(empty);
    assert.deepEqual(writes.at(-1).paths,[rows[0].path,rows[3].path]);
    assert.equal(await evaluate('clipEntry().clipboardSequence'),sequence);
    await open(dest);await clearPrompt();
    assert.equal(await paste('#prompt'),false);
    await awaitIds([ids[0],ids[3]]);
    assert.equal(await evaluate("$('#prompt').value"),'');
    await open(source);await copy(placeholder);
    assert.deepEqual(writes.at(-1).paths,[rows[3].path]);
    await open(dest);await clearPrompt();sequence++;
    assert.equal(await paste('#prompt','','replacement.png'),false);
    await wait("StarportComposer.readAttachments()[0]?.name==='replacement.png'");
    assert.equal(await evaluate('clipEntry()'),null);

    await open(source);await copy(webOnly);
    assert.equal(await evaluate('systemClipboard.text'),rows[4].path);
    await open(dest);await clearPrompt();
    assert.equal(await paste('#prompt',rows[4].path),false);
    await awaitIds([ids[4]]);
    assert.equal(await evaluate("$('#prompt').value"),'');

    await open(source);
    await evaluate("document.head.append(el('meta',{name:'starport-mobile-channel',content:'1'}))");
    const nativeWrites=writes.length;
    await copy(imageOnly);
    assert.equal(writes.length,nativeWrites);
    assert.equal(await evaluate('clipEntry().nativeMode'),'browser-image');
    await open(dest);await clearPrompt();
    assert.equal(await paste('#prompt','','clipboard.png',true),false);
    await awaitIds([ids[0]]);
    await evaluate("document.querySelector('meta[name=starport-mobile-channel]').remove()");
  });

  await t.test('queue editing preserves text through the attachment refresh and saves it',async()=>{
    await open(source);await copy(original);await open(dest);
    if(await evaluate("$('.queue-toggle').getAttribute('aria-expanded')==='false'"))await click('.queue-toggle');
    await evaluate("[...$('.queue-item').querySelectorAll('button')].find(node=>node.textContent===t('修改')).click()");
    await wait("!!$('.queue-editor')");
    await evaluate("$('.queue-editor').setSelectionRange(7,7)");
    assert.equal(await paste('.queue-editor',normalized),true);
    await wait("$('.queue-item .attachment-list')?.children.length===5 && !$('.queue-save').disabled");
    assert.equal(await evaluate("$('.queue-editor').value"),'Queued '+normalized);
    await click('.queue-save');
    await wait("!$('.queue-editor')");
    const saved=store.queue.get(dest.id,queued.id);
    assert.equal(saved.content,'Queued '+normalized);
    assert.deepEqual(saved.details.attachments.map(row=>row.id),ids);
  });

  await t.test('paste is de-duplicated, skips missing IDs and respects capacity and active task limits',async()=>{
    await open(source);await copy(original);await open(dest);await clearPrompt();
    await paste('#prompt',normalized);await awaitIds(ids);
    await paste('#prompt',normalized);await wait('!StarportComposer.busy');
    assert.deepEqual(await evaluate('StarportComposer.ids()'),ids);
    const clips='starport-attachments-'+await evaluate('draftKey()');
    for(const [draft,warning] of [
      [Array.from({length:12},(_,i)=>({id:'draft-'+i,size:0})),'每条消息最多添加 16 个附件'],
      [[{id:'large-draft',size:24*1024**2}],'附件总大小超过 24 MB']
    ]){
      await evaluate('applyLanguage("zh");localStorage.setItem('+js(clips)+','+js(js(draft))+')');
      await paste('#prompt',normalized);
      await wait("!StarportComposer.busy && !$('#toast').hidden && $('#toast').textContent.includes("+js(warning)+')');
      assert.equal(await evaluate('StarportComposer.ids().length'),draft.length);
    }
    await clearPrompt();
    await evaluate("state.run={takesAttachments:false}");
    assert.equal(await paste('#prompt',normalized),true);
    assert.equal(await evaluate("$('#prompt').value"),normalized);
    assert.deepEqual(await evaluate('StarportComposer.ids()'),[]);
    await evaluate("state.run=null");
    await clearPrompt();
    await evaluate("const pending=clipEntry();pending.attachments.push({id:crypto.randomUUID()});localStorage.setItem("+js(key)+",JSON.stringify(pending))");
    await paste('#prompt',normalized);await awaitIds(ids);
    await wait("$('#toast').textContent.includes('部分附件已不存在')");
  });

  await t.test('inline edit attaches, removes and replaces on resend, while text-only edit omits IDs',async()=>{
    await open(source);await copy(original);await open(edited);
    await click(selector(plainEdit,'.message-edit'));
    const field='.message-edit-form textarea';
    await evaluate("window.originalField=$("+js(field)+");originalField.setSelectionRange(originalField.value.length,originalField.value.length)");
    assert.equal(await paste(field,normalized),true);
    await wait("$('.message-edit-attachments .attachment-list')?.children.length===5");
    assert.equal(await evaluate("document.activeElement===originalField"),true);
    await click('.message-edit-attachments .attachment-remove');
    assert.equal(await evaluate("$(\x22.message-edit-form textarea\x22)===originalField"),true);
    await evaluate("window.editBodies=[];const clipboardApi=api;api=(path,method,body,...rest)=>{if(path.endsWith('/edit'))editBodies.push(body);return clipboardApi(path,method,body,...rest)}");
    await click('.message-edit-form button[type=submit]');
    await wait("state.messages.length===2 && state.messages.at(-1).status==='complete' && !$('.message-edit-form')");
    assert.deepEqual(await evaluate('editBodies[0].attachments'),ids.slice(1));
    assert.deepEqual(store.messages(edited.id)[0].details.attachments.map(row=>row.id),ids.slice(1));
    await click('.message.user .message-edit');
    await evaluate("originalField=$('.message-edit-form textarea');originalField.value='Text only';originalField.dispatchEvent(new Event('input'))");
    await click('.message-edit-form button[type=submit]');
    await wait("state.messages[0].content==='Text only' && state.messages.at(-1).status==='complete'");
    assert.deepEqual(await evaluate('editBodies[1]'),{text:'Text only'});
  });

  await t.test('reply, code, text-only user and manual copy clear the attachment payload',async()=>{
    await open(source);
    for(const alternate of [selector(assistant),selector(assistant,'.code-copy'),selector(noAttachments)]){
      await copy(original);
      await evaluate('document.querySelector('+js(alternate)+').onclick()');
      assert.equal(await evaluate('clipEntry()'),null);
    }
    await copy(original);
    await copy(dispatch);
    assert.deepEqual(await evaluate('systemClipboard'),{text:'Task assigned to the main model',formats:['text/plain']});
    assert.equal(await evaluate('clipEntry()'),null);
    await copy(original);
    await evaluate("document.dispatchEvent(new ClipboardEvent('copy',{bubbles:true}))");
    assert.equal(await evaluate('clipEntry()'),null);
  });
  await t.test('the execCommand compatibility path keeps its own payload',async()=>{
    await open(source);
    await evaluate(`navigator.clipboard.write=async()=>{throw Error('Access denied')};
      const exec=document.execCommand.bind(document);
      document.execCommand=(action,...args)=>{
        if(action!=='copy')return exec(action,...args);
        const data=new DataTransfer();
        const area=document.activeElement;
        area.dispatchEvent(new ClipboardEvent('copy',{clipboardData:data,bubbles:true,cancelable:true}));
        systemClipboard={text:data.getData('text/plain'),html:data.getData('text/html'),formats:[...data.types]};
        return true;
      };`);
    await copy(original);
    assert.equal(await evaluate('clipEntry().textNormalized'),normalized);
    assert.deepEqual(await evaluate('systemClipboard.formats'),['text/plain','text/html']);
  });
  assert.deepEqual(browser.errors,[]);
});
