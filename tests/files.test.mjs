import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,writeFileSync,readFileSync,realpathSync,mkdirSync,symlinkSync,truncateSync,rmSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {setTimeout as wait} from 'node:timers/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import vm from 'node:vm';
import {localFilePath,FileActions} from '../src/files.mjs';
import {createHub} from '../src/server.mjs';

test('local paths preserve Unicode and punctuation, resolve against the conversation, and reject protocols/devices',()=>{
  const cwd='C:\\work\\project';
  assert.equal(localFilePath('file:///C:/work/%E6%8A%A5%E5%91%8A%20draft.md#L12',cwd,'win32'),'C:\\work\\报告 draft.md');
  assert.equal(localFilePath('notes/report.md:12:4',cwd,'win32'),'C:\\work\\project\\notes\\report.md');
  assert.equal(localFilePath('report.md#L12-L15',cwd,'win32'),'C:\\work\\project\\report.md');
  assert.equal(localFilePath('C:\\work\\报告 (a,b) & `$(test).md',cwd,'win32'),'C:\\work\\报告 (a,b) & `$(test).md');
  for(const bad of ['https://example.com/a.md','javascript:alert(1)','file://server/share/a.md','\\\\server\\share\\a.md','\\\\?\\C:\\a.md','C:relative.md','C:\\a.md:payload','C:\\a.md\nwhoami','file:///C:/a%00.md','%5C%5Cserver%5Cfile.md'])assert.throws(()=>localFilePath(bad,cwd,'win32'),undefined,bad);
});

test('file actions check existence and select an editor for code instead of executing its file association',async()=>{
  const dir=realpathSync.native(mkdtempSync(join(tmpdir(),'starport-file-actions-'))),calls=[];
  const service=new FileActions({launch:async(action,path)=>{calls.push({action,path});return {ok:true};}});
  const file=join(dir,'报告 (a,b) & `$(test).md');writeFileSync(file,'synthetic document');
  writeFileSync(join(dir,'example.py'),'synthetic code');
  await service.perform('reveal',pathToFileURL(file).href,dir);
  await service.perform('open','报告 (a,b) & `$(test).md',dir);
  await service.perform('open-with',file,dir);
  await service.perform('open','example.py',dir);
  assert.deepEqual(calls.map(c=>c.action),['reveal','open','open-with','open-with']);
  assert.equal(calls[0].path,file);assert.equal(readFileSync(file,'utf8'),'synthetic document');
  await assert.rejects(service.perform('open','missing.md',dir),/没找到这个文件/);
  await assert.rejects(service.perform('delete',file,dir),/操作无效/);
  assert.equal(calls.length,4);
});

test('folder paths open in Explorer through both Open and Reveal and cannot be run',async()=>{
  const {dir,calls,service}=fileFixture(),folder=join(dir,'预览 draft.cmd');
  mkdirSync(folder);
  const folderUrl=pathToFileURL(folder).href+'/';
  assert.deepEqual(await service.resolve(folderUrl,dir),{path:folder,name:'预览 draft.cmd',directory:true});
  for(const reference of [folder,folderUrl,'./预览 draft.cmd/']){
    for(const action of ['open','reveal']){
      const result=await service.perform(action,reference,dir);
      assert.equal(result.action,'open-folder');
      assert.deepEqual(calls.at(-1),{action:'open-folder',path:folder});
    }
  }
  await assert.rejects(service.perform('open-with',folder,dir),/请选择一个文件/);
  await assert.rejects(service.perform('run',folder,dir),/请选择一个文件/);
  assert.equal(calls.length,6);
});

test('file action HTTP requires same-origin authorization and uses the selected chat workspace',async t=>{
  const dir=realpathSync.native(mkdtempSync(join(tmpdir(),'starport-file-api-'))),calls=[];
  writeFileSync(join(dir,'report.md'),'synthetic report');
  writeFileSync(join(dir,'Launch.BAT'),'synthetic batch file');
  const registry={list:async()=>[],resolve:()=>({}),probe:async()=>({})};
  const hub=createHub({dataDir:dir,port:0,registry,fileActions:new FileActions({launch:async(action,path)=>{calls.push({action,path});return {ok:true};}})});
  const port=await hub.listen();t.after(()=>hub.close());
  const chat=hub.store.newChat({workspace:dir}),url='http://127.0.0.1:'+port+'/api/files/';
  const headers={'X-Hub-Token':hub.token,'Content-Type':'application/json'},body=JSON.stringify({reference:'report.md',chatId:chat.id});
  assert.equal((await fetch(url+'reveal',{method:'POST',body})).status,401);
  assert.equal((await fetch(url+'reveal',{method:'POST',body,headers:{...headers,Origin:'https://example.com'}})).status,403);
  assert.equal((await fetch(url+'open',{headers})).status,404);
  const resolved=await fetch(url+'resolve',{method:'POST',body,headers});assert.equal(resolved.status,200);assert.equal((await resolved.json()).path,join(dir,'report.md'));assert.equal(calls.length,0);
  for(const action of ['open','reveal','open-with'])assert.equal((await fetch(url+action,{method:'POST',body,headers})).status,200);
  assert.deepEqual(calls.map(c=>c.action),['open','reveal','open-with']);
  assert.ok(calls.every(c=>c.path===join(dir,'report.md')));
  assert.equal((await fetch(url+'open',{method:'POST',headers,body:JSON.stringify({chatId:'missing',reference:'report.md'})})).status,404);
  assert.equal((await fetch(url+'open',{method:'POST',headers,body:JSON.stringify({chatId:chat.id,reference:'javascript:alert(1)'})})).status,400);
  assert.equal(calls.length,3);assert.equal(hub.store.list().chats.length,1);
  const runBody=JSON.stringify({reference:'Launch.BAT',chatId:chat.id});
  assert.equal((await fetch(url+'run',{method:'POST',body:runBody})).status,401);
  const run=await fetch(url+'run',{method:'POST',body:runBody,headers});
  assert.equal(run.status,200);
  assert.deepEqual(calls.at(-1),{action:'run',path:join(dir,'Launch.BAT')});
  assert.equal((await fetch(url+'run',{method:'POST',body,headers})).status,400);
  assert.equal(calls.length,4);
});

function fileFixture(){
  const dir=realpathSync.native(mkdtempSync(join(tmpdir(),'starport-file-search-'))),calls=[];
  const service=new FileActions({launch:async(action,path)=>{calls.push({action,path});return {ok:true};}});
  const add=relative=>{const file=join(dir,relative);mkdirSync(join(file,'..'),{recursive:true});writeFileSync(file,'synthetic file');return file;};
  return {dir,calls,service,add};
}

test('a search by name always asks first, even for one Unicode or encoded match',async()=>{
  const f=fileFixture(),html=f.add('地下城自走棋/莉芙攻击预览-离线-v07.html');
  const note=f.add('地下城自走棋/notes/报告 draft.md');f.add('unrelated/报告 draft.md');
  const only=async(action,reference)=>{
    const result=await f.service.perform(action,reference,f.dir);
    assert.equal(result.ambiguous,true);assert.equal(result.source,'search');assert.equal(result.candidates.length,1);
    assert.equal(f.calls.length,0);return result.candidates[0].path;
  };
  assert.equal(await only('open','莉芙攻击预览-离线-v07.html'),html);
  assert.equal(await only('reveal','notes/%E6%8A%A5%E5%91%8A%20draft.md#L12-L15'),note);
  const script=f.add('地下城自走棋/打开预览.cmd');
  assert.equal(await only('run','打开预览.cmd'),script);
  await f.service.perform('open',encodeURIComponent(script),f.dir);
  assert.deepEqual(f.calls.at(-1),{action:'open-with',path:script});
  await f.service.perform('run',encodeURIComponent(script),f.dir);
  assert.deepEqual(f.calls.at(-1),{action:'run',path:script});
});

test('Windows runs a batch file with a literal path and its containing folder as cwd',{skip:process.platform!=='win32'},async()=>{
  const dir=realpathSync.native(mkdtempSync(join(tmpdir(),'starport-run-batch-')));
  const folder=join(dir,'批处理 & (%OS%) !test!');mkdirSync(folder);
  const filename=join(folder,'运行 %OS% & !test!.bat');
  writeFileSync(filename,'@echo off\r\n> "starport-ran.txt" echo batch-ran\r\n');
  const result=await new FileActions().perform('run',pathToFileURL(filename).href,dir);
  assert.equal(result.ok,true);
  const receipt=join(folder,'starport-ran.txt');
  for(let attempt=0;attempt<40;attempt++){
    const content=await readFile(receipt,'utf8').catch(error=>{if(error.code!=='ENOENT')throw error;return '';});
    if(content.trim()==='batch-ran')return;
    await wait(50);
  }
  assert.fail('The batch did not write to its own folder');
});

test('exact paths win and duplicate fallback results never launch an arbitrary file',async()=>{
  const f=fileFixture(),one=f.add('a/report.md'),two=f.add('b/report.md');
  const result=await f.service.perform('open','report.md',f.dir);
  assert.equal(result.ambiguous,true);assert.equal(result.searchIncomplete,false);
  assert.deepEqual(result.candidates.map(file=>file.path),[one,two]);assert.equal(f.calls.length,0);
  await f.service.perform('reveal',two,f.dir);assert.deepEqual(f.calls,[{action:'reveal',path:two}]);
  const direct=f.add('report.md');assert.equal((await f.service.resolve('report.md',f.dir)).path,direct);
  await assert.rejects(()=>f.service.resolve('missing/report.md',f.dir),/没找到这个文件/);
});

test('missing explicit and parent paths do not become workspace basename guesses',async()=>{
  const f=fileFixture();f.add('nested/report.md');
  const outside=realpathSync.native(mkdtempSync(join(tmpdir(),'starport-outside-files-')));
  for(const reference of [join(f.dir,'report.md'),join(outside,'report.md'),'../outside/report.md'])await assert.rejects(()=>f.service.perform('open',reference,f.dir),/文件不存在/);
  assert.equal(f.calls.length,0);
});

test('selected canonical paths preserve literal URL escapes and anchor-like filenames',async()=>{
  const f=fileFixture(),one=f.add('a/报告%20draft.md'),two=f.add('b/报告%20draft.md');f.add('b/报告 draft.md');
  const result=await f.service.perform('open','报告%2520draft.md',f.dir);
  assert.equal(result.ambiguous,true);assert.deepEqual(result.candidates.map(file=>file.path),[one,two]);
  await f.service.perform('open',encodeURIComponent(two),f.dir);assert.equal(f.calls.at(-1).path,two);
  const anchored=f.add('a/report.md#L12');await f.service.perform('open',encodeURIComponent(anchored),f.dir);
  assert.equal(f.calls.at(-1).path,anchored);
});

test('fallback excludes directory links, outside targets and cycles',async()=>{
  const f=fileFixture(),outside=realpathSync.native(mkdtempSync(join(tmpdir(),'starport-linked-files-')));
  writeFileSync(join(outside,'secret.md'),'outside workspace');
  symlinkSync(outside,join(f.dir,'external'),process.platform==='win32'?'junction':'dir');
  symlinkSync(f.dir,join(f.dir,'cycle'),process.platform==='win32'?'junction':'dir');
  await assert.rejects(()=>f.service.resolve('secret.md',f.dir),/没找到这个文件/);
  const inside=f.add('real/inside.md');assert.deepEqual((await f.service.resolve('inside.md',f.dir)).candidates.map(file=>file.path),[inside]);
});

test('a partial search does not auto-open a single candidate or report a definite absence',async()=>{
  const f=fileFixture();const found=f.add('a/report.md');mkdirSync(join(f.dir,'b'));
  const bounded=new FileActions({searchLimits:{maxEntries:3},launch:async()=>assert.fail('Partial search must ask for a choice')});
  const result=await bounded.perform('open','report.md',f.dir);
  assert.equal(result.ambiguous,true);assert.equal(result.searchIncomplete,true);assert.equal(result.candidates[0].path,found);
  await assert.rejects(()=>bounded.resolve('absent.md',f.dir),error=>error.status===404&&error.data.searchIncomplete&&error.data.folder===f.dir);
});

test('subfolder search and ambiguity stay bound to the selected chat through the file API',async t=>{
  const f=fileFixture(),one=f.add('a/report.md'),two=f.add('b/report.md'),unique=f.add('sub/preview.html');
  const registry={list:async()=>[],resolve:()=>({}),probe:async()=>({})};
  const hub=createHub({dataDir:join(f.dir,'data'),port:0,registry,fileActions:f.service});
  const port=await hub.listen();t.after(()=>hub.close());const chat=hub.store.newChat({workspace:f.dir});
  const other=f.add('other/preview.html'),otherChat=hub.store.newChat({workspace:join(f.dir,'other')});
  const request=(action,reference,chatId=chat.id)=>fetch('http://127.0.0.1:'+port+'/api/files/'+action,{method:'POST',headers:{'X-Hub-Token':hub.token,'Content-Type':'application/json'},body:JSON.stringify({reference,chatId})});
  assert.equal((await(await request('resolve','sub/preview.html')).json()).path,unique);
  const duplicate=await(await request('open','report.md')).json();assert.equal(duplicate.ambiguous,true);assert.equal(f.calls.length,0);
  assert.deepEqual(duplicate.candidates.map(file=>file.path),[one,two]);
  await request('open',two);assert.equal(f.calls[0].path,two);
  assert.equal((await(await request('resolve','preview.html',otherChat.id)).json()).path,other);
  for(const action of ['open','reveal']){
    const response=await request(action,'./sub/');
    assert.equal(response.status,200);
    assert.equal((await response.json()).action,'open-folder');
    assert.deepEqual(f.calls.at(-1),{action:'open-folder',path:join(f.dir,'sub')});
  }
});

const runtime=vm.createContext({URL,document:Object.assign(new EventTarget(),{querySelector:()=>null}),console:{warn(){},log(){}}});
for(const file of ['public/vendor/marked.min.js','public/vendor/katex.min.js','public/markdown.js','public/files.js'])vm.runInContext(readFileSync(new URL('../'+file,import.meta.url),'utf8'),runtime);
test('clicking a Windows executable link sends a Run action while documents still Open',()=>{
  const requests=[];
  runtime.api=async(path,method,body)=>{requests.push({path,method,body});return {};};
  runtime.t=key=>key;
  for(const [reference,action] of [['launch.BAT','run'],['file:///D:/project/Launch%20Game.EXE','run'],['scripts/start.cmd#L2','run'],['source.py','open'],['guide.md','open']]){
    const node={removeAttribute(){},setAttribute(){},addEventListener(){},classList:{add(){}},dataset:{}};
    runtime.StarportFiles.bind(node,reference,{chatId:'fixture'});
    node.onclick({preventDefault(){}});
    assert.equal(requests.at(-1).path,'/files/'+action);
    assert.equal(requests.at(-1).body.reference,reference);
  }
});
test('Markdown file links retain exact destinations without enabling arbitrary URL schemes or changing equations',()=>{
  const href='file:///C:/work/PROJECT_QUICK_START.md',references=[];
  const html=runtime.StarportMarkdown.render('[PROJECT_QUICK_START.md]('+href+') and $x_i^2$ and [site](https://example.com)',{localLink:ref=>{if(!runtime.StarportFiles.isReference(ref))return null;references.push(ref);return '#local-'+references.length;}});
  assert.deepEqual(references,[href]);assert.match(html,/href="#local-1"/);assert.match(html,/href="https:\/\/example.com"/);assert.match(html,/class="katex"/);
  for(const value of ['javascript:alert(1)','data:text/html,abc','https://example.com/file.md','mailto:me@example.com','#chapter'])assert.equal(runtime.StarportFiles.isReference(value),false,value);
  assert.equal(runtime.StarportFiles.isReference('C:\\Profiles\\example\\preview-drafts\\'),true);
  assert.equal(runtime.StarportFiles.isReference('drafts/previews/'),true);
});
test('plain file references are detected without turning web URLs or emails into local files',()=>{
  const find=text=>Array.from(runtime.StarportFiles.plainReferences(text),r=>r.reference);
  assert.deepEqual(find('👉 PROJECT_QUICK_START.md，见 notes/report.pdf。'),['PROJECT_QUICK_START.md','notes/report.pdf']);
  assert.deepEqual(find('https://example.com/report.md someone@report.md and report.md'),['report.md']);
  assert.deepEqual(find('文件 C:\\work\\报告 draft.md，完成。'),['C:\\work\\报告 draft.md']);
  assert.deepEqual(find('打开莉芙攻击预览-v07.cmd 与 scripts/build.ps1'),['打开莉芙攻击预览-v07.cmd','scripts/build.ps1']);
  assert.equal(runtime.StarportFiles.isReference('打开莉芙攻击预览-v07.cmd'),true);
  assert.deepEqual(find('运行局域网启动.EXE，完成。'),['运行局域网启动.EXE']);
});

const imageFormats=[
  ['PNG','image/png',Buffer.from('89504e470d0a1a0a','hex')],
  ['jpg','image/jpeg',Buffer.from('ffd8ff','hex')],
  ['jpeg','image/jpeg',Buffer.from('ffd8ff','hex')],
  ['gif','image/gif',Buffer.from('GIF89a')],
  ['webp','image/webp',Buffer.from('RIFF\0\0\0\0WEBP')],
  ['bmp','image/bmp',Buffer.from('BM')],
  ['ico','image/x-icon',Buffer.from('00000100','hex')],
  ['avif','image/avif',Buffer.from('000000206674797061766966','hex')],
  ['svg','image/svg+xml',Buffer.from('\ufeff <?xml version="1.0"?>\n<!-- comment -->\n<!DOCTYPE svg [<!ENTITY x "a>b">]><!-- svg --><svg xmlns="http://www.w3.org/2000/svg"/>')]
];

test('image reads and GET/HEAD identify bytes, return safe headers and revalidate changed files',async t=>{
  const f=fileFixture();
  const hub=createHub({dataDir:join(f.dir,'data'),port:0,registry:{list:async()=>[]},fileActions:f.service});
  t.after(async()=>{await hub.close();rmSync(f.dir,{recursive:true,force:true});});
  const root='http://127.0.0.1:'+await hub.listen(),chat=hub.store.newChat({workspace:f.dir});
  const message=hub.store.message(chat.id,'assistant','codex','图片都在 `nested` 文件夹里。');
  const request=(reference,options={})=>fetch(root+'/api/files/image?'+new URLSearchParams({reference,chatId:chat.id,
    sourceChatId:chat.id,sourceMessageId:message.id,...options.query}),
    {method:options.method,headers:{'X-Hub-Token':hub.token,...options.headers}});
  for(const [ext,mime,bytes] of imageFormats){
    const name='结果%20#L12 (1).'+ext,file=f.add('nested/'+name),reference=encodeURIComponent(name)+'#L12';
    writeFileSync(file,bytes);
    assert.deepEqual(await f.service.readImage(reference,f.dir,{origin:{content:message.content}}),{
      path:file,name,mime,bytes,etag:'"'+createHash('sha256').update(bytes).digest('base64url')+'"',
      foundInReply:true
    });
    const response=await request(reference);
    assert.equal(response.status,200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);
    for(const [header,value] of Object.entries({'Content-Type':mime,'Cache-Control':'private, no-store',
      'X-Content-Type-Options':'nosniff','X-Starport-File-Path':encodeURIComponent(file),'X-Starport-File-Name':encodeURIComponent(name)})){
      assert.equal(response.headers.get(header),value);
    }
    if(ext==='svg')assert.equal(response.headers.get('Content-Security-Policy'),"default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox");
    assert.match(response.headers.get('Content-Disposition'),/^inline; filename="[\x20-\x7e]+"; filename\*=UTF-8''.*%281%29\./);
    const tag=response.headers.get('ETag');
    const notModified=await request(reference,{headers:{'If-None-Match':'"other", W/'+tag}});
    assert.equal(notModified.status,304);assert.equal(await notModified.text(),'');
    for(const header of ['ETag','Cache-Control','X-Starport-File-Path','X-Starport-File-Name'])assert.equal(notModified.headers.get(header),response.headers.get(header));
    const head=await request(reference,{method:'HEAD'});
    assert.equal(head.status,200);assert.equal(head.headers.get('Content-Length'),String(bytes.length));assert.equal(await head.text(),'');
    const attachment=await request(reference,{query:{download:'1'},headers:{'If-None-Match':tag}});
    assert.equal(attachment.status,200);assert.match(attachment.headers.get('Content-Disposition'),/^attachment;/);
    const changed=Buffer.concat([bytes,Buffer.from(' ')]);writeFileSync(file,changed);
    const refreshed=await request(reference,{headers:{'If-None-Match':tag}});
    assert.equal(refreshed.status,200);assert.notEqual(refreshed.headers.get('ETag'),tag);
    assert.deepEqual(Buffer.from(await refreshed.arrayBuffer()),changed);
  }
  const mismatched=f.add('actually-gif.png');writeFileSync(mismatched,'GIF87a');
  assert.equal((await request('actually-gif.png')).headers.get('Content-Type'),'image/gif');
  assert.deepEqual(f.calls,[]);
});

test('image reads reject invalid contents, paths, oversized and ambiguous requests',async t=>{
  const f=fileFixture(),png=imageFormats[0][2];
  const hub=createHub({dataDir:join(f.dir,'data'),port:0,registry:{list:async()=>[]},fileActions:f.service});
  t.after(async()=>{await hub.close();rmSync(f.dir,{recursive:true,force:true});});
  const root='http://127.0.0.1:'+await hub.listen(),chat=hub.store.newChat({workspace:f.dir});
  const request=(reference,chatId=chat.id)=>fetch(root+'/api/files/image?'+new URLSearchParams({reference,chatId}),{headers:{'X-Hub-Token':hub.token}});
  for(const name of ['report.md','note.txt','.env'])writeFileSync(f.add(name),png);
  writeFileSync(f.add('html.png'),'<html><script></script></html>');
  writeFileSync(f.add('empty.png'),'');
  writeFileSync(f.add('nul.svg'),'<svg/>\0');
  writeFileSync(f.add('bad-utf8.svg'),Buffer.from([0xff,0xfe]));
  writeFileSync(f.add('text.svg'),'<html><svg/></html>');
  writeFileSync(f.add('broken.svg'),'<svg incomplete');
  writeFileSync(f.add('xml.png'),'<svg/>');
  truncateSync(f.add('large.png'),20*1024*1024+1);
  mkdirSync(join(f.dir,'folder.png'));
  for(const name of ['a/duplicate.png','b/duplicate.png'])writeFileSync(f.add(name),png);
  for(const [reference,status] of Object.entries({'report.md':415,'note.txt':415,'.env':415,'html.png':415,
    'empty.png':415,'nul.svg':415,'bad-utf8.svg':415,'text.svg':415,'broken.svg':415,'xml.png':415,'large.png':413,'folder.png':400,
    'missing.png':404,'file://server/share/image.png':400,'\\\\server\\share\\image.png':400,'%00.png':400})){
    await assert.rejects(f.service.readImage(reference,f.dir),error=>(error.status??400)===status,reference);
    const response=await request(reference);assert.equal(response.status,status,reference);
  }
  await assert.rejects(f.service.readImage('a/duplicate.png',f.dir,{maxBytes:4}),{status:413});
  assert.equal((await request('a/duplicate.png','unknown-chat')).status,404);
  const duplicate=await request('duplicate.png');assert.equal(duplicate.status,409);
  const data=await duplicate.json();assert.equal(typeof data.error,'string');
  assert.deepEqual(data.resolve,await f.service.readImage('duplicate.png',f.dir));
  assert.deepEqual(f.calls,[]);
});

test('the image route uses desktop and mobile device authorization',async t=>{
  const f=fileFixture();writeFileSync(f.add('photo.png'),imageFormats[0][2]);
  const hub=createHub({dataDir:join(f.dir,'data'),port:0,mobilePort:0,registry:{list:async()=>[]},fileActions:f.service,
    mobileOptions:{scan:()=>({lan:[{name:'Loopback',ip:'127.0.0.1'}]}),probe:async()=>({})}});
  t.after(async()=>{await hub.close();rmSync(f.dir,{recursive:true,force:true});});
  const desktop='http://127.0.0.1:'+await hub.listen(),chat=hub.store.newChat({workspace:f.dir});
  const path='/api/files/image?'+new URLSearchParams({reference:'photo.png',chatId:chat.id});
  const admin=(path,method,data)=>fetch(desktop+'/api/mobile/'+path,{method,headers:{'X-Hub-Token':hub.token},body:data&&JSON.stringify(data)});
  assert.equal((await fetch(desktop+path)).status,401);
  assert.equal((await fetch(desktop+path,{headers:{Cookie:'hub='+hub.token}})).status,200);
  assert.equal((await admin('config','PATCH',{enabled:true})).status,200);
  const remote='http://127.0.0.1:'+hub.mobileServer.address().port;
  assert.equal((await fetch(remote+path)).status,401);
  const {code}=await (await admin('pair-code','POST')).json();
  const pair=await fetch(remote+'/api/mobile/pair',{method:'POST',body:JSON.stringify({code})});
  const device=await pair.json(),cookie=pair.headers.get('Set-Cookie').split(';')[0];
  for(const headers of [{'X-Starport-Device':device.deviceToken},{Authorization:'Bearer '+device.deviceToken},{Cookie:cookie}]){
    assert.equal((await fetch(remote+path,{headers})).status,200);
    assert.equal((await fetch(remote+path,{headers:{...headers,'Sec-Fetch-Site':'cross-site'}})).status,403);
  }
  assert.equal((await admin('devices/'+device.deviceId,'DELETE')).status,200);
  const revoked=await fetch(remote+path,{headers:{Cookie:cookie}});
  assert.equal(revoked.status,401);assert.equal((await revoked.json()).code,'DEVICE_REVOKED');
});

test('only mobile-channel image links fetch a preview instead of opening a file on the computer',async()=>{
  const source=readFileSync(new URL('../public/files.js',import.meta.url),'utf8');
  for(const [channel,reference,preview] of [['0','photo.png',false],['1','file:///C:/photo.AVIF#L12',true],['1','notes.md',false]]){
    const calls=[];
    const stub=()=>({classList:{add(){},remove(){}},dataset:{},addEventListener(){},append(){},focus(){},setAttribute(){},removeAttribute(){},showModal(){this.open=true;}});
    const context={URL,URLSearchParams,AbortController,setTimeout,clearTimeout,navigator:{onLine:true},t:key=>key,el:stub,
      document:Object.assign(new EventTarget(),{querySelector:()=>({content:channel}),body:{append(){}}}),
      api:async(path,method)=>{calls.push([path,method]);return {};},
      fetch:async path=>{calls.push([path,'GET']);return {status:404,json:async()=>({error:'文件不存在'})};}};
    vm.runInNewContext(source,context);
    const node=stub();context.StarportFiles.bind(node,reference,{chatId:'fixture'});
    await node.onclick({preventDefault(){}});
    assert.deepEqual(calls,preview?[['/api/files/image?'+new URLSearchParams({reference,chatId:'fixture'}),'GET']]:[['/files/open','POST']]);
  }
});

test('keyboard focus stays on Copy path when a link without a trailing slash resolves to a folder',async()=>{
  const document=Object.assign(new EventTarget(),{querySelector:()=>null});
  class Element extends EventTarget {
    constructor(tag,attrs={},children=[]){
      super();Object.assign(this,attrs,{tag,children,style:{},dataset:{},isConnected:true});
    }
    classList={toggle(){}};
    setAttribute(){}
    closest(){return null;}
    getBoundingClientRect(){return {left:24,bottom:40};}
    append(...nodes){this.children.push(...nodes);}
    replaceChildren(...nodes){
      if(this.contains(document.activeElement))document.activeElement=document.body;
      this.children=nodes;
    }
    contains(node){return node===this||this.children.includes(node);}
    querySelectorAll(selector){
      assert.equal(selector,'button:not(:disabled)');
      return this.children.filter(child=>child.tag==='button'&&!child.disabled);
    }
    querySelector(selector){return this.querySelectorAll(selector)[0];}
    focus(){document.activeElement=this;}
  }
  document.body=new Element('body');
  const lookup=Promise.withResolvers(),copied=[];
  const path='C:/workspace/drafts';
  const directory={directory:true,path};
  const calls=[];
  const context={document,Element,window:new EventTarget(),innerWidth:800,innerHeight:600,
    getSelection:()=>null,el:(...args)=>new Element(...args),t:key=>key,toast(){},
    navigator:{clipboard:{writeText:async text=>copied.push(text)}},
    api:async(route,method,payload)=>{
      calls.push([route,method,payload.reference,payload.chatId]);
      return calls.length===1?lookup.promise:directory;
    }};
  vm.runInNewContext(readFileSync(new URL('../public/files.js',import.meta.url),'utf8'),context);
  const link=new Element('a');document.body.append(link);link.focus();
  context.StarportFiles.bindMenu(link,'./drafts',{chatId:'fixture'});
  link.dispatchEvent(Object.assign(new Event('keydown',{cancelable:true}),{key:'F10',shiftKey:true}));
  const menu=document.body.children.at(-1);
  assert.equal(document.activeElement.text,'打开');
  menu.onkeydown({key:'End',preventDefault(){}});
  assert.equal(document.activeElement.text,'复制路径');

  lookup.resolve(directory);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(menu.children.filter(node=>node.tag==='button').map(button=>button.text),['打开文件夹','复制路径']);
  assert.equal(document.activeElement,menu.children.at(-1));
  document.activeElement.onclick();
  assert.equal(document.activeElement,link);
  assert.equal(menu.hidden,true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(copied,[path]);
  assert.deepEqual(calls,Array(2).fill(['/files/resolve','POST','./drafts','fixture']));
});
