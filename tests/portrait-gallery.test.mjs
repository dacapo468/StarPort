import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { PortraitGallery } from '../src/portrait-gallery.mjs';
import { createHub } from '../src/server.mjs';
import { BUILTIN_COMPANION_SPECS } from '../src/workflows/builtin-gears.mjs';

const shipped = join(import.meta.dirname, '../public/world/companion-portraits');
const winter = new Set(['chatgpt', 'gemini', 'glm', 'deepseek', 'minimax']);
const fixtureStore = () => {
  const data = new Map();
  return { setting: (k, fallback) => data.get(k) ?? fallback, setSetting: (k, v) => data.set(k, v) };
};

async function temp(t) {
  const path = await mkdtemp(join(tmpdir(), 'starport-portraits-'));
  t.after(() => rm(path, { recursive: true, force: true, maxRetries: 8 }));
  return path;
}

test('each workbench companion has its own credited, genuinely transparent artwork', async () => {
  const gallery = new PortraitGallery(fixtureStore(), '');
  const all = gallery.all(BUILTIN_COMPANION_SPECS, [], {});
  const seen = new Set();
  const extras = new Set();
  const labels = new Map();
  for (const { id, avatarImage } of BUILTIN_COMPANION_SPECS) {
    const key = avatarImage.slice(0, -4);
    const { items, current, recommended, explicit } = all[id];
    assert.equal(recommended, 'builtin:' + (winter.has(key) ? key + '-winter.png' : avatarImage));
    assert.equal(current, recommended);
    assert.equal(items[0].id, recommended);
    assert.equal(explicit, null);
    assert.equal(items.filter(item => item.file === avatarImage).length, 1);
    const pairs = key === 'glm' ? 2 : key === 'hunyuan' ? 0 : 1;
    for (const tag of ['girl', 'chibi']) {
      assert.equal(items.filter(item => item.file.endsWith('-' + tag + '.png')).length, pairs);
    }
    for (const item of items) {
      assert.ok(!seen.has(item.id), item.id);
      seen.add(item.id);
      assert.ok(item.name && item.nameEn && item.credit);
      assert.ok(!item.file.includes('/') && !item.file.includes('..'));
      const isClassic = item.file === avatarImage;
      if (!isClassic) {
        assert.ok(item.file.startsWith(key + '-'));
        extras.add(item.file);
        if (item.file.endsWith('-winter.png')) {
          assert.match(item.source, /^https:\/\/www\.bilibili\.com\/opus\/\d+$/);
          assert.match(item.credit, /ZipZipPipe/);
        } else {
          assert.match(item.source, /^https:\/\/github\.com\/ApprenTice-Von\/AI-Fanworks\/blob\/[^/]+\/ApprenTice\/AI-Girls-and-Chibis\/[\w-]+\.png$/);
          assert.match(item.credit, /ApprenTice/);
        }
      }
      const image = sharp(join(shipped, isClassic ? '' : 'gallery', item.file));
      const meta = await image.metadata();
      assert.ok(meta.hasAlpha && meta.width >= 800 && meta.height >= 1200, item.file);
      const alpha = await image.extractChannel('alpha').raw().toBuffer();
      let clear = 0, solid = 0;
      for (const pixel of alpha) {
        if (pixel < 12) clear++;
        if (pixel > 230) solid++;
      }
      assert.ok(clear > alpha.length * 0.1 && solid > alpha.length * 0.1, item.file);
      labels.set(item.src, item.name);
    }
  }
  assert.equal(seen.size, 35);
  assert.equal(labels.size, seen.size);
  assert.deepEqual(extras, new Set(await readdir(join(shipped, 'gallery'))));
  assert.deepEqual(gallery.all([{id:'mine', name:'ChatGPT', provider:'codex'}], [], {}).mine.items, []);
  assert.equal(gallery.all([{id:'new_id', builtinKey:'default_glm'}], [], {}).new_id.items.length, 6);
});

test('only an implicit choice follows the next release, including a missing or damaged catalog', async t => {
  const dir = await temp(t);
  const store = fixtureStore(), comp = { id:'default_chatgpt' };
  await mkdir(join(dir, 'gallery'));
  for (const file of ['chatgpt.png','gallery/chatgpt-one.png','gallery/chatgpt-two.png']) {
    await writeFile(join(dir, file), 'fixture');
  }
  const description = featured => JSON.stringify({ chatgpt: { featured, items:
    ['chatgpt-one.png','chatgpt-two.png','chatgpt-unavailable.png','claude.png','chatgpt-../a.png'].map(file => ({
      file, name: file, nameEn: file, artist:'Example', source:'https://github.com/example/art'
    })) } });
  const open = () => new PortraitGallery(store, dir, dir);
  const read = () => open().all([comp], [], {})[comp.id];
  const publish = data => writeFile(join(dir, 'gallery.json'), data);
  assert.equal(read().current, 'builtin:chatgpt.png');
  await publish(description('chatgpt-one.png'));
  assert.equal(read().items.length, 3);
  assert.equal(read().current, 'builtin:chatgpt-one.png');
  await publish(description('chatgpt-two.png'));
  assert.equal(read().current, 'builtin:chatgpt-two.png');
  open().save(comp, [], {}, read().current);
  await publish(description('chatgpt-one.png'));
  assert.equal(read().current, 'builtin:chatgpt-two.png');
  assert.equal(read().recommended, 'builtin:chatgpt-one.png');
  await publish('{');
  assert.equal(read().current, 'builtin:chatgpt.png');
  assert.equal(read().explicit, 'builtin:chatgpt-two.png');
  await publish(description('chatgpt-unavailable.png'));
  assert.equal(read().current, 'builtin:chatgpt-two.png');
  assert.equal(read().recommended, 'builtin:chatgpt.png');
  open().save(comp, [], {}, null);
  assert.equal(read().current, 'builtin:chatgpt.png');
  await publish(description('chatgpt-one.png'));
  assert.equal(read().current, 'builtin:chatgpt-one.png');
});

test('old matching copies follow defaults, same-name replacements and cross-companion choices survive', async t => {
  const world = await temp(t);
  const old = join(world, 'portraits');
  await mkdir(old);
  await copyFile(join(shipped, 'chatgpt.png'), join(old,'chatgpt.png'));
  const store = fixtureStore();
  const gallery = new PortraitGallery(store, world);
  const comp = { id:'default_chatgpt' };
  const bindings = { [comp.id]:'chatgpt.png' };
  const files = [{ filename:'chatgpt.png', size:(await readFile(join(old,'chatgpt.png'))).length, updatedAt:1, url:'/custom' }];
  const read = () => gallery.all([comp], files, bindings)[comp.id];
  assert.equal(read().current, 'builtin:chatgpt-winter.png');
  await writeFile(join(old, 'chatgpt.png'), Buffer.alloc(files[0].size));
  files[0].updatedAt++;
  assert.equal(read().current, 'legacy:chatgpt.png');
  assert.equal(read().items.at(-1).src, '/custom');
  bindings[comp.id] = 'claude.png';
  assert.equal(read().current, 'legacy:claude.png');
  assert.ok(read().items.at(-1).src.endsWith('/claude.png'));
  await copyFile(join(shipped, 'claude.png'), join(old,'claude.png'));
  files.push({ filename:'claude.png', size:(await readFile(join(old,'claude.png'))).length, updatedAt:1, url:'/old-copy' });
  assert.equal(read().current, 'legacy:claude.png');
  assert.equal(read().items.at(-1).credit, '原设 · ZipZipPipe');
  assert.match(read().items.at(-1).source, /^https:\/\/www\.bilibili\.com\//);
  gallery.save(comp, files, bindings, null);
  assert.equal(read().current, 'builtin:chatgpt-winter.png');
  assert.equal(read().explicit, null);
  assert.ok(read().items.every(item => item.id !== 'builtin:claude.png'));
  assert.equal(bindings[comp.id], 'claude.png');
});

test('gallery API isolates custom portraits and exports only selected custom artwork across restarts', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'starport-gallery-api-'));
  let hub, origin;
  t.after(async () => {
    await hub?.close();
    await rm(dataDir, { recursive:true, force:true, maxRetries:8 });
  });
  async function start() {
    hub = createHub({ dataDir, port:0, mobilePort:0, seedBuiltinWorkbenchCompanions:true,
      registry:{ list:async () => [], resolve:() => null, record() {} } });
    origin = 'http://127.0.0.1:' + await hub.listen();
    assert.deepEqual((await hub.plugins.queue).failed, []);
  }
  await start();
  const request = (path, body) => fetch(origin + '/api/' + path, {
    method: body ? 'POST' : 'GET', body: JSON.stringify(body),
    headers:{'X-Hub-Token':hub.token,'Content-Type':'application/json',Origin:origin}
  });
  const json = async (path, body) => {
    const response = await request(path, body);
    if (!response.ok) assert.fail(await response.text());
    return response.json();
  };
  const a = 'default_chatgpt', b = 'default_claude';
  const set = async (companionId, selection, upload) => (await json('world/portrait',{companionId,selection,upload})).gallery;
  const pack = () => json('templates/companions/' + a + '/export');
  const initial = await json('world/companions');
  assert.equal(initial.portraitGalleries[a].current,'builtin:chatgpt-winter.png');
  assert.equal((await request('world/portrait',{companionId:a,selection:'builtin:claude.png'})).status,400);
  assert.equal((await request('world/portrait',{companionId:'unknown',selection:null})).status,404);
  assert.equal((await request('world/portrait',{companionId:a,selection:null,upload:{name:'photo.png',data:'bad'}})).status,400);
  const classic = await set(a, 'builtin:chatgpt.png');
  assert.equal(classic.explicit, classic.current);
  const upload = async key => ({name:'my image.png',data:(await readFile(join(shipped, key + '.png'))).toString('base64')});
  const one = await upload('claude'), two = await upload('kimi');
  assert.equal((await request('world/portrait',{companionId:a,selection:null,upload:{...one,name:'invalid.gif'}})).status,400);
  assert.deepEqual((await json('world/companions')).portraitGalleries[a],classic);
  const first = await set(a,null,one), second = await set(b,null,two);
  assert.notEqual(first.current, second.current);
  assert.equal(first.items.at(-1).name, 'my image');
  assert.equal((await set(a,null,one)).items.length, first.items.length);
  assert.equal((await request('world/portrait',{companionId:b,selection:first.current})).status,400);
  const file = first.items.at(-1).src.slice(5);
  assert.deepEqual(Buffer.from(await (await request(file)).arrayBuffer()),Buffer.from(one.data,'base64'));
  assert.equal((await request(file.replace(a,b))).status,404);
  assert.equal((await request('world/portrait?companion='+a+'&name=..%2Fsecret.png')).status,404);
  assert.equal((await pack()).assets.portrait.dataBase64,one.data);
  await hub.close();
  await start();
  const after = await json('world/companions');
  assert.equal(after.portraitGalleries[a].current, first.current);
  assert.equal(after.portraitGalleries[b].current, second.current);
  assert.deepEqual(after.portraitBindings,initial.portraitBindings);
  assert.deepEqual(after.avatarBindings,initial.avatarBindings);
  assert.deepEqual(after.portraits,initial.portraits);
  assert.equal(after.portraitGalleries[b].items.some(item=>item.id===first.current),false);
  await set(a,'builtin:chatgpt-apprentice-girl.png');
  assert.equal((await pack()).assets.portrait,undefined);
  assert.equal((await set(a,null)).current,'builtin:chatgpt-winter.png');
  assert.equal((await pack()).assets.portrait,undefined);
  await json('world/companion-sync',{companionId:a,deleted:true});
  assert.equal((await request(file)).status,404);
});

test('portrait download approval requires a matching, nonempty digest', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'starport-portrait-confirm-'));
  const hub = createHub({ dataDir, port: 0, mobilePort: 0, seedBuiltinWorkbenchCompanions: true,
    registry: { list: async () => [], resolve: () => null }, workshopOptions: { managed: true, autoRefresh: false } });
  t.after(async () => {
    await hub.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 8 });
  });
  const origin = 'http://127.0.0.1:' + await hub.listen();
  const item = hub.workshop.get('portrait-chatgpt-apprentice-girl');
  const installs = [];
  hub.workshop.install = async (...args) => { installs.push(args); };
  for (const sha256 of [undefined, '', 'f'.repeat(64)]) {
    const response = await fetch(origin + '/api/world/portrait', {
      method: 'POST',
      headers: { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({
        companionId: 'default_chatgpt', selection: 'builtin:' + item.entry.split('/').at(-1), allowDownload: true, sha256
      })
    });
    assert.equal(response.status, 409);
  }
  assert.deepEqual(installs, []);
});

test('portrait uploads, deletion and bindings require local same-origin authorization in source mode', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'starport-portrait-auth-'));
  const hub = createHub({ dataDir, port: 0, mobilePort: 0, seedBuiltinWorkbenchCompanions: true,
    registry: { list: async () => [], resolve: () => null }, workshopOptions: { managed: false, autoRefresh: false } });
  t.after(async () => {
    await hub.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 8 });
  });
  const origin = 'http://127.0.0.1:' + await hub.listen();
  const request = (path, method, body, headers = { Origin: origin }) => fetch(origin + '/api/' + path, {
    method, headers: { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  await request('world/companions', 'GET');
  const companionId = 'default_chatgpt';
  const name = 'local.png';
  const data = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==';
  const upload = { name, data, companionId };
  for (const headers of [{}, { Origin: origin, 'X-Forwarded-Host': 'example.test' }]) {
    const cases = [
      ['world/portrait', 'POST', upload], ['world/portrait', 'DELETE', { name }],
      ['world/portrait', 'POST', { companionId, selection: null }],
      ['world/companion-sync', 'POST', { companionId, portrait: name }],
      ['world/companion-sync', 'POST', { companionId, portraitBindings: { [companionId]: name } }],
      ['workbench/roster/members/' + companionId + '/config', 'PATCH', { portrait: name }],
      ['templates/companions/import', 'POST', { format: 'starport-companion-template', template: { portrait: name } }]
    ];
    for (const [path, method, body] of cases) assert.equal((await request(path, method, body, headers)).status, 403, path);
    assert.equal((await request('world/companion-sync', 'POST', { companionId }, headers)).status, 200);
  }
  assert.equal((await request('world/portrait', 'POST', upload)).status, 201);
  assert.equal((await request('world/companion-sync', 'POST', { companionId, portrait: name })).status, 200);
  for (const input of [{ allowDownload: 'true' }, { sha256: 'not-a-digest' }]) {
    assert.equal((await request('world/portrait', 'POST', { companionId, selection: null, ...input })).status, 400);
  }
  assert.equal((await request('world/portrait', 'GET', undefined, {})).status, 400);
  assert.equal((await request('world/portrait?name=' + name, 'GET', undefined, {})).status, 200);
  assert.equal((await request('world/portrait', 'DELETE', { name })).status, 200);
});

test('uploaded portraits and avatars can be deleted, and whoever used them returns to the default', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'starport-delete-uploads-'));
  const hub = createHub({ dataDir, port: 0, mobilePort: 0, seedBuiltinWorkbenchCompanions: true,
    registry: { list: async () => [], resolve: () => null }, workshopOptions: { managed: false, autoRefresh: false } });
  t.after(async () => {
    await hub.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 8 });
  });
  const origin = 'http://127.0.0.1:' + await hub.listen();
  const request = (path, method, body, headers = { Origin: origin }) => fetch(origin + '/api/' + path, {
    method, headers: { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const json = async (...args) => {
    const response = await request(...args);
    if (!response.ok) assert.fail(await response.text());
    return response.json();
  };
  const a = 'default_chatgpt', b = 'default_claude';
  const picture = async key => (await readFile(join(shipped, key + '.png'))).toString('base64');
  await json('world/companions', 'GET');

  // Portraits: deleting an unused one keeps the choice, deleting the one in use restores the default.
  const upload = async (companionId, key) => (await json('world/portrait', 'POST',
    { companionId, selection: null, upload: { name: key + '.png', data: await picture(key) } })).gallery;
  const first = (await upload(a, 'claude')).current, second = (await upload(a, 'kimi')).current;
  const other = (await upload(b, 'claude')).current;
  assert.equal(other, first, 'the same picture has the same name in another gallery');
  const erase = (selection, companionId = a, headers) => request('world/portrait', 'DELETE', { companionId, selection }, headers);
  assert.equal((await erase(first, a, {})).status, 403);
  for (const bad of ['builtin:chatgpt.png', 'custom:../../hub.sqlite', 'custom:' + 'f'.repeat(64) + '.png', null]) {
    assert.equal((await erase(bad)).status, 404, String(bad));
  }
  assert.equal((await erase(first, 'unknown')).status, 404);
  let { gallery } = await (await erase(first)).json();
  assert.equal(gallery.current, second);
  assert.equal(gallery.items.some(item => item.id === first), false);
  ({ gallery } = await (await erase(second)).json());
  assert.equal(gallery.current, 'builtin:chatgpt-winter.png');
  assert.equal(gallery.explicit, null);
  assert.deepEqual(await readdir(join(dataDir, 'world', 'gallery-portraits', a)), []);
  assert.equal((await json('world/companions', 'GET')).portraitGalleries[b].current, first);
  assert.equal((await erase(first)).status, 404);

  // Avatars share one library.
  const data = await picture('claude');
  const added = await json('world/companion-avatar', 'POST', { name: 'mine.png', data });
  const name = added.avatarImage.filename;
  assert.equal(added.companionAvatars.find(item => item.filename === name).custom, true);
  assert.equal(added.companionAvatars.filter(item => item.custom).length, 1);
  hub.workflows.updateCompanion(b, { avatarImage: name });
  const own = hub.workflows.createCompanion({ name: 'Own', provider: 'claude', avatarImage: name });
  hub.store.setSetting('workflows.workbenchConfigs', { [a]: { avatarImage: name, persona: 'kept' } });
  assert.equal((await request('world/companion-avatar', 'DELETE', { name: 'claude.png' })).status, 400);
  assert.equal(hub.workflows.companion(b).avatarImage, name);
  const removed = await json('world/companion-avatar', 'DELETE', { name });
  assert.equal(removed.companionAvatars.some(item => item.custom), false);
  assert.deepEqual(removed.reset, { [b]: 'claude.png', [own.id]: '' });
  assert.equal(hub.workflows.companion(b).avatarImage, 'claude.png');
  assert.equal(hub.workflows.companion(own.id).avatarImage, '');
  assert.deepEqual(hub.store.setting('workflows.workbenchConfigs', {}), { [a]: { persona: 'kept' } });
  assert.equal((await request('world/companion-avatar?name=' + name, 'GET')).status, 404);
});
