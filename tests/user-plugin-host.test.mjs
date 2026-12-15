import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PluginHost } from '../src/plugins.mjs';

const id='my-tool';
const filename=id+'.mjs';
const route='/api/user-plugins/'+id+'/test';
const moduleSource=value=>`
  export const name = '${id}';
  export function apply(ctx){
    ctx.effect(() => ctx.routes.add('${route}', () => ({status:200,data:${JSON.stringify(value)}})));
    ctx.effect(() => ctx.ui.register({id:'${id}',slots:[]}));
  }
`;
async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'starport-user-plugin-'));
  const dataDir=join(root,'data'),dir=join(root,'official'),hosts=[];
  t.after(async()=>{
    for(const host of hosts)await host.close();
    await rm(root,{recursive:true,force:true});
  });
  const start=async()=>{
    const host=new PluginHost({dir,dataDir});
    hosts.push(host);
    await host.manifest();
    return host;
  };
  return {start,root,dataDir,dir};
}

test('import is dormant, confirmation survives restart, disable leaves code and remove leaves data',async t=>{
  const {start}=await fixture(t);
  let host=await start();
  const source=moduleSource('running')+`
    if (globalThis.__starportUserPluginBlocked) throw Error('loaded while disabled');
  `;
  globalThis.__starportUserPluginBlocked=true;
  t.after(()=>{delete globalThis.__starportUserPluginBlocked;});
  await assert.rejects(host.importUserPlugin({filename,source,confirmed:'true'}),{status:403});
  const {catalog}=await host.importUserPlugin({filename,source,confirmed:true});
  assert.equal(catalog.plugins[0].source,'user');
  assert.equal(catalog.plugins[0].error,null);
  assert.equal(catalog.plugins[0].enabled,false);
  assert.equal(catalog.plugins[0].needsConfirmation,true);
  await assert.rejects(host.importUserPlugin({filename,source,confirmed:true}),{status:409});
  assert.deepEqual((await host.reload()).failed,[]);
  await assert.rejects(host.setEnabled(id,true),{status:403});
  delete globalThis.__starportUserPluginBlocked;
  const result=await host.setEnabled(id,true,{confirmed:true});
  assert.equal(result.plugin.active,true);
  assert.equal(result.plugin.needsConfirmation,false);
  assert.equal(result.manifest.plugins[0].id,id);
  assert.deepEqual(await host.handle('GET',route),{status:200,data:'running'});
  const data=join(host.ctx.pluginDataDir(id),'saved.txt');
  await writeFile(data,'saved');
  await host.close();
  host=await start();
  assert.equal(host.listCatalog().plugins[0].active,true);
  await host.setEnabled(id,false);
  assert.equal(await host.handle('GET',route),null);
  await access(join(host.userDir,filename));
  await host.close();
  globalThis.__starportUserPluginBlocked=true;
  host=await start();
  assert.equal(host.listCatalog().plugins[0].error,null);
  assert.equal(host.listCatalog().plugins[0].needsConfirmation,false);
  delete globalThis.__starportUserPluginBlocked;
  await host.setEnabled(id,true);
  const removed=await host.removeUserPlugin(id);
  assert.deepEqual(removed.catalog.plugins,[]);
  assert.deepEqual(removed.manifest.plugins,[]);
  await assert.rejects(access(join(host.userDir,filename)),{code:'ENOENT'});
  await access(data);
  await host.importUserPlugin({filename,source,confirmed:true});
  await assert.rejects(host.setEnabled(id,true),{status:403});
});

test('reload keeps the working code after failed edits and refreshes active code on success',async t=>{
  const {start}=await fixture(t),host=await start();
  await host.importUserPlugin({filename,source:moduleSource('original'),confirmed:true});
  await host.setEnabled(id,true,{confirmed:true});
  const file=join(host.userDir,filename);
  await writeFile(file,'export function {');
  assert.equal((await host.reload()).failed.length,1);
  assert.equal((await host.handle('GET',route)).data,'original');
  assert.ok(host.listCatalog().plugins[0].error);
  await writeFile(file,`
    export function apply(ctx){
      ctx.routes.add('${route}', () => ({status:200,data:'partial'}));
      ctx.ui.register({id:'music',slots:[]});
    }
  `);
  assert.match((await host.reload()).failed[0].error,/自身界面/);
  assert.equal((await host.handle('GET',route)).data,'original');
  await writeFile(file,`
    export function apply(ctx){
      ctx.effect(() => ctx.routes.add('/api/user-plugins/${id}/%2e%2e/other', () => null));
    }
  `);
  assert.match((await host.reload()).failed[0].error,/命名空间/);
  assert.equal((await host.handle('GET',route)).data,'original');
  await writeFile(file,moduleSource('updated'));
  assert.deepEqual((await host.reload()).reloaded,[id]);
  assert.equal((await host.handle('GET',route)).data,'updated');
  assert.equal(host.listCatalog().plugins[0].error,null);
  await unlink(file);
  assert.deepEqual((await host.reload()).removed,[id]);
  await host.importUserPlugin({filename,source:moduleSource('new'),confirmed:true});
  await assert.rejects(host.setEnabled(id,true),{status:403});
});

test('rejects reserved, escaping and duplicate paths, including symlinks',async t=>{
  const {start,root,dir}=await fixture(t);
  await mkdir(dir);
  await writeFile(join(dir,'other.mjs'),"export const name='hidden-official'; export const meta={optional:true,defaultEnabled:false}; export function apply(){}");
  const host=await start(),source=moduleSource('test');
  for(const filename of ['../my-tool.mjs','my-tool.mjs\n','C:my-tool.mjs','MY-TOOL.mjs','nul.mjs']){
    await assert.rejects(host.importUserPlugin({filename,source,confirmed:true}),{status:400});
  }
  for(const filename of ['music.mjs','hidden-official.mjs','other.mjs']){
    await assert.rejects(host.importUserPlugin({filename,source,confirmed:true}),{status:409});
  }
  await assert.rejects(host.importUserPlugin({filename,source:'é'.repeat(524289),confirmed:true}),{status:413});
  await mkdir(host.userDir,{recursive:true});
  const outside=join(root,'outside.mjs');
  await writeFile(outside,source);
  try{await symlink(outside,join(host.userDir,filename),'file');}
  catch(error){
    if(error.code!=='EPERM'||process.platform!=='win32')throw error;
    await symlink(dir,join(host.userDir,filename),'junction');
  }
  await assert.rejects(host.importUserPlugin({filename,source,confirmed:true}),{status:409});
  await writeFile(join(host.userDir,'music.mjs'),source);
  const {failed}=await host.reload();
  assert.ok(failed.some(entry=>entry.file===filename&&/符号链接/.test(entry.error)));
  assert.ok(failed.some(entry=>entry.file==='music.mjs'&&/官方/.test(entry.error)));
  await assert.rejects(host.setEnabled(id,true,{confirmed:true}),{status:409});
  assert.equal(await host.handle('GET',route),null);
});

test('user aliases cannot take over active official plugin registrations',async t=>{
  const {start,dir}=await fixture(t);
  await mkdir(dir);
  await writeFile(join(dir,'official-tool.mjs'),`
    export const name='official-tool';
    export function apply(ctx){
      ctx.effect(()=>ctx.routes.add('/api/official-tool',()=>({status:200,data:'official'})));
      ctx.effect(()=>ctx.ui.register({id:'official-tool'}));
    }
  `);
  const host=await start();
  for(const [alias,source,message] of [
    ['alias-name',"export const name='official-tool'; export function apply(){}",/name/],
    ['alias-route',"export function apply(ctx){ ctx.routes.add('/api/official-tool',()=>null); }",/命名空间/],
    ['alias-ui',"export function apply(ctx){ ctx.ui.register({id:'official-tool'}); }",/自身界面/],
    ['alias-data',"export function apply(ctx){ ctx.pluginDataDir('official-tool'); }",/数据目录名称无效/]
  ]){
    await host.importUserPlugin({filename:alias+'.mjs',source,confirmed:true});
    await assert.rejects(host.setEnabled(alias,true,{confirmed:true}),message);
    assert.deepEqual(await host.handle('GET','/api/official-tool'),{status:200,data:'official'});
    assert.deepEqual((await host.manifest()).plugins.map(plugin=>plugin.id),['official-tool']);
    assert.equal(host.listCatalog().plugins.find(plugin=>plugin.id===alias).active,false);
  }
});

test('a newly added official plugin takes precedence over a running user plugin with the same ID',async t=>{
  const {start,dir}=await fixture(t);
  const host=await start();
  await host.importUserPlugin({filename,source:moduleSource('user'),confirmed:true});
  await host.setEnabled(id,true,{confirmed:true});
  await mkdir(dir);
  await writeFile(join(dir,'official-filename.mjs'),`
    export const name='${id}';
    export const meta={optional:true};
    export function apply(ctx){
      ctx.effect(()=>ctx.ui.register({id:'${id}',title:'Official tool'}));
    }
  `);
  const {reloaded,failed}=await host.reload();
  assert.deepEqual(reloaded,[id]);
  assert.equal(failed.length,1);
  assert.match(failed[0].error,/官方插件冲突/);
  assert.equal(await host.handle('GET',route),null);
  assert.equal((await host.manifest()).plugins[0].title,'Official tool');
  assert.equal(host.listCatalog().plugins.length,1);
  assert.equal(host.listCatalog().plugins[0].active,true);
  await unlink(join(dir,'official-filename.mjs'));
  await host.reload();
  assert.equal(host.listCatalog().plugins[0].needsConfirmation,true);
  assert.equal(host.listCatalog().plugins[0].active,false);
});
