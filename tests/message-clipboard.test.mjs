import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHub } from '../src/server.mjs';
import { ClipboardActions } from '../src/clipboard.mjs';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAEUlEQVR4nGP8zwACTGASRgEAFEABBVDVLjgAAAAASUVORK5CYII=';
const registry = {list:async()=>[], resolve:()=>({command:process.execPath}),
  probe:async()=>({nativeAutoReview:true}), models:async()=>({models:[]}), record(){}};

async function fixture(t, clipboardActions) {
  const dir = await mkdtemp(join(tmpdir(), 'starport-clipboard-api-'));
  const hub = createHub({port:0, dataDir:join(dir,'data'), registry, clipboardActions,
    mobileOptions:{scan:()=>({lan:[{name:'Test LAN',ip:'192.168.1.42'}],tailscaleIp:null,magicDns:null}),probe:async()=>({})},
    implementations:{codex:async({emit})=>emit({type:'final-answer',text:'Done'})}});
  t.after(async()=>{await hub.close();await rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
  const origin = 'http://127.0.0.1:' + await hub.listen();
  const request = (path, method='GET', data, remote, deviceToken) => fetch((remote||origin)+'/api'+path,{
    method, headers:{'X-Hub-Token':hub.token,...deviceToken&&{'X-Starport-Device':deviceToken},
      ...data!==undefined&&{'Content-Type':'application/json'}},
    body:data===undefined?undefined:JSON.stringify(data)
  });
  return {dir,hub,request};
}

test('batch and native clipboard validate IDs and use only resolved attachments', async t => {
  let sequence = 50;
  const writes = [];
  const {dir,hub,request} = await fixture(t,{
    async writeFiles(paths,image){writes.push({paths,image});return {sequence:++sequence,hasImage:!!image};},
    async sequence(){return sequence;}
  });
  const {attachments} = hub;
  const folderPath = join(dir, '含 空格 [folder]');
  await mkdir(folderPath);
  const folder = await attachments.folder(folderPath);
  const file = await attachments.upload({name:'note.txt',data:Buffer.from('file').toString('base64')});
  const image = await attachments.upload({name:'画.png',data:png});
  const sketch = await attachments.upload({name:'sketch.png',data:png,kind:'sketch'});
  const web = attachments.web({title:'Web',url:'https://example.org/notes',text:'content'});
  const missing = randomUUID();
  const batch = (ids)=>request('/attachments/batch','POST',{ids});
  const copy = (ids)=>request('/attachments/clipboard','POST',{ids});
  assert.deepEqual(await (await batch([image.id,image.id,missing,web.id])).json(), {attachments:[image,web],missing:[missing]});
  for (const ids of [null, 'x', [file.path], ['not-an-id'], Array(17).fill(image.id)]) {
    assert.equal((await batch(ids)).status,400);
    assert.equal((await copy(ids)).status,400);
  }
  assert.equal((await request('/attachments/clipboard','POST',{paths:[file.path]})).status,400);
  assert.equal((await copy([missing])).status,400);
  assert.equal(writes.length,0);
  for(const row of [image,sketch]){
    const reply=await (await copy([row.id])).json();
    assert.equal(reply.mode,'windows');assert.equal(reply.hasImage,true);
    assert.deepEqual(writes.at(-1),{paths:[row.path],image:{path:row.path,mime:row.mime}});
    assert.deepEqual(await (await request('/attachments/clipboard/sequence')).json(),{ok:true,sequence:reply.sequence});
  }
  await rm(file.path);
  assert.deepEqual(await (await copy([image.id,file.id,folder.id,web.id,file.id])).json(),
    {ok:true,mode:'windows',sequence:53,fileCount:3,hasImage:false,skippedCount:1,
      fallbackText:[image.name,file.name,folder.name,web.path].join('\n')});
  assert.deepEqual(writes.at(-1),{paths:[image.path,file.path,folder.path],image:null});
  assert.ok((await stat(file.path)).isFile());
  assert.deepEqual(await (await copy([web.id])).json(),
    {ok:true,mode:'web-only',sequence:null,fileCount:0,hasImage:false,skippedCount:1,fallbackText:web.path});
  await rmdir(folderPath);
  assert.equal((await (await copy([folder.id])).json()).mode,'missing');
  assert.equal(writes.length,3);

  const config=await request('/mobile/config','PATCH',{enabled:true});
  assert.ok(config.ok,await config.text());
  const pairing=await (await request('/mobile/pair-code','POST',{})).json();
  const remote='http://127.0.0.1:'+hub.mobileServer.address().port;
  const paired = await request('/mobile/pair','POST',{code:pairing.code},remote);
  assert.ok(paired.ok);
  const {deviceToken}=await paired.json();
  assert.equal((await request('/attachments/clipboard','POST',{ids:[image.id]},remote,deviceToken)).status,403);
  assert.equal((await request('/attachments/clipboard/sequence','GET',undefined,remote,deviceToken)).status,403);
  assert.deepEqual(await (await request('/attachments/batch','POST',{ids:[image.id]},remote,deviceToken)).json(),
    {attachments:[image],missing:[]});
  assert.equal(writes.length,3);
});

test('attachment clipboard endpoints return 501 without a Windows adapter', async t => {
  const {request}=await fixture(t);
  // This test worker has its own process. Changing the platform only exercises the route guard.
  const platform=Object.getOwnPropertyDescriptor(process,'platform');
  Object.defineProperty(process,'platform',{value:'linux'});
  try {
    assert.equal((await request('/attachments/clipboard','POST',{ids:[]})).status,501);
    assert.equal((await request('/attachments/clipboard/sequence')).status,501);
  } finally { Object.defineProperty(process,'platform',platform); }
});

test('editing replaces, keeps or clears attachment IDs and rejects invalid lists before truncation', async t=>{
  const unwritable = {writeFiles(){assert.fail('Native write');},sequence(){assert.fail('Native sequence');}};
  const {dir,hub,request}=await fixture(t,unwritable);
  const {attachments,store,runner}=hub;
  const one=await attachments.upload({name:'one.txt',data:'YQ=='});
  const two=await attachments.upload({name:'two.txt',data:'Yg=='});
  const big=Array.from({length:4},()=>attachments.insert(attachments.fileRow({
    name:'large.txt',data:Buffer.alloc(7*1024**2,65).toString('base64')
  })));
  const chat=store.newChat({workspace:dir,provider:'codex',options:{codex:{model:'fixture-model'}}});
  let msg=store.message(chat.id,'user','codex','Original','complete',{attachments:[one]});
  const edit=fields=>request('/chats/'+chat.id+'/messages/'+msg.id+'/edit','POST',{text:'Edited',...fields});
  for(const ids of [[randomUUID()],Array(17).fill(two.id),big.map(row=>row.id),null]){
    assert.equal((await edit({attachments:ids})).status,400);
    assert.equal(store.messages(chat.id)[0].id,msg.id);
  }
  for(const [fields, expected] of [[{},[one.id]],[{text:'',attachments:[two.id,two.id]},[two.id]],[{attachments:[]},[]]]){
    const response=await edit(fields), result=await response.json();
    assert.equal(response.status,202,JSON.stringify(result));
    assert.deepEqual((result.user.details.attachments||[]).map(row=>row.id),expected);
    if(fields.text==='')assert.equal(result.user.content,'请查看这些附件。');
    msg=result.user;
    await runner.active.get(chat.id)?.done;
  }
});

test('native Windows sequence is read through the PowerShell STA helper', {
  skip:process.platform!=='win32'
}, async ()=>{
  const sequence=await new ClipboardActions().sequence();
  assert.ok(Number.isInteger(sequence) && sequence>=0 && sequence<=0xffffffff, String(sequence));
});

test('PowerShell constructs a file drop, copy effect and optional image before flushing', {
  skip:process.platform!=='win32'
}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),'starport-clipboard-ps-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:100}));
  const script=join(dir,'isolated.ps1'), picture=join(dir,'图 [test] & image.png'), webp=join(dir,'unsupported.webp');
  const source=await readFile(new URL('../scripts/windows-clipboard.ps1',import.meta.url),'utf8');
  const flush='[Windows.Forms.Clipboard]::SetDataObject($data, $true, 10, 40)';
  const sequence='[StarportClipboard]::GetClipboardSequenceNumber()';
  assert.ok(source.includes(flush)&&source.includes(sequence));
  const inspect=`
    if ($data.GetFileDropList()[0] -cne $request.paths[0]) { throw 'File drop mismatch' }
    $effect = $data.GetData('Preferred DropEffect', $false)
    if ([Convert]::ToBase64String($effect.ToArray()) -ne 'AQAAAA==') { throw 'Expected DROPEFFECT_COPY' }
    if ($hasImage) {
        if ($data.GetImage().Width -ne 2) { throw 'Invalid bitmap' }
        if ([Convert]::ToBase64String($data.GetData('PNG', $false).ToArray()) -ne '${png}') { throw 'PNG bytes changed' }
        # Exclusive access succeeds only after the original GDI+ file handle has closed.
        [IO.File]::Open($request.image.path, 'Open', 'ReadWrite', 'None').Dispose()
    } elseif ($data.ContainsImage()) { throw 'Unexpected bitmap' }
  `;
  await Promise.all([writeFile(script,source.replaceAll(sequence,'[uint32]42').replace(flush,inspect)),
    writeFile(picture,Buffer.from(png,'base64')),writeFile(webp,'Unsupported image fixture')]);
  const exe=join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  for(const [path,mime,hasImage] of [[picture,'image/png',true],[webp,'image/webp',false]]){
    const result=spawnSync(exe,['-NoLogo','-NoProfile','-NonInteractive','-STA','-ExecutionPolicy','Bypass','-File',script],{
      input:Buffer.from(JSON.stringify({action:'write',paths:[path],image:{path,mime}})).toString('base64'),
      encoding:'utf8',windowsHide:true,timeout:8000});
    assert.equal(result.status,0,result.stderr||result.error?.message);
    assert.deepEqual(JSON.parse(result.stdout),{sequence:42,hasImage});
  }
});

test('PowerShell helper parses stdin JSON and rejects invalid requests before invoking the clipboard', {
  skip:process.platform!=='win32'
}, () => {
  const script=fileURLToPath(new URL('../scripts/windows-clipboard.ps1',import.meta.url));
  const exe=join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const args=['-NoLogo','-NoProfile','-NonInteractive','-STA','-ExecutionPolicy','Bypass'];
  const parsed=spawnSync(exe,[...args,'-Command',
    '$tokens=$null; $errors=$null; [System.Management.Automation.Language.Parser]::ParseFile($env:STARPORT_CLIPBOARD_TEST_SCRIPT,[ref]$tokens,[ref]$errors)>$null; if($errors){$errors; exit 1}'],
    {env:{...process.env,STARPORT_CLIPBOARD_TEST_SCRIPT:script},encoding:'utf8',windowsHide:true,timeout:8000});
  assert.equal(parsed.status,0,parsed.stdout+parsed.stderr);
  for (const [request,error] of [
    [{action:'$(exit 0)'},/Unsupported clipboard action/],
    [{action:'write',paths:script},/Invalid clipboard paths/],
    [{action:'write',paths:['relative [汉字].txt']},/Invalid clipboard path/],
    [{action:'write',paths:[script],image:{path:'unrelated'}},/Invalid clipboard image/]
  ]){
    const result=spawnSync(exe,[...args,'-File',script],{
      input:Buffer.from(JSON.stringify(request)).toString('base64'),encoding:'utf8',windowsHide:true,timeout:8000});
    assert.equal(result.status,1,result.error?.message);
    assert.match(result.stderr,error);
  }
});
