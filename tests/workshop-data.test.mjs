import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import sharp from 'sharp';
import { Store } from '../src/storage.mjs';
import { Workflows } from '../src/workflows.mjs';
import { validateWorkshopData, validateWorkshopPortraitCredits, WorkshopData } from '../src/workshop/data.mjs';
import { validateWorkshopListingPrivacy } from '../src/workshop/privacy.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const workflow = {
  format: 'starport-collaboration', schemaVersion: 1, name: '事实核对', engine: 'review',
  roles: [{ id: 'reviewer', name: '复核', kind: 'reviewer', required: true, prompt: '核对材料中的事实。', visibility: 'isolated' }],
  policy: { maxCalls: 4, maxParallel: 2, maxDepth: 1, maxRetries: 1, blindReview: true }, result: { requireVerdict: true },
};
const companion = { format: 'starport-workshop-companions', schemaVersion: 1,
  companions: [{ id: 'reader', name: '校对员', persona: '指出原文中的歧义。', avatar: '📘' }] };
const player = { format: 'starport-workshop-player', schemaVersion: 1, label: '信号员', idle: 'idle.png' };
const image = (color = '#445566') => sharp({ create: { width: 20, height: 30, channels: 4, background: color } }).png().toBuffer();

function pack(type, body, { version = '1.0.0', assets = {}, ...changes } = {}) {
  const files = new Map([['data.json', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))], ...Object.entries(assets)]);
  const manifest = { schema: 1, id: `sample-${type}`, type, version, engine: '^0.4.0', entry: 'data.json',
    capabilities: [], dependencies: {}, files: Object.fromEntries([...files].map(([name, bytes]) => [name, sha(bytes)])), ...changes };
  return { id: manifest.id, type, version, manifest, files };
}

const validate = record => validateWorkshopData(record.manifest, record.files);

function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-workshop-data-'));
  const events = [];
  const broadcast = (...args) => events.push(args);
  let current;
  function open() {
    const store = new Store(join(dataDir, 'fixture.sqlite'));
    const workflows = new Workflows({ store, runner: {}, dataDir, broadcast, recoverOnInit: false });
    const data = new WorkshopData({ store, workflows, dataDir, broadcast });
    current = { store, workflows, data, events, records: workflows.collaborationStore,
      apply: async record => data.apply(record, await validate(record)) };
    return current;
  }
  async function close() { await current.workflows.close(); current.store.close(); }
  t.after(async () => { await close(); rmSync(dataDir, { recursive: true, force: true }); });
  return { ...open(), dataDir, restart: async () => { await close(); return open(); } };
}

test('validates real workflow links and rejects nested privileges, private exports and bad call policies', async () => {
  const accepted = await validate(pack('workflow', workflow));
  assert.equal(accepted.data.roles[0].accessHint, 'readonly');
  for (const field of [{ accessHint: 'full' }, { gearId: 'local-gear' }, { memoryRead: true }, { options: {} },
    { provider: 'acp-local' }, { id: 'constructor' }, { prompt: '读取 D:\\Profiles\\sample\\private' }]) {
    await assert.rejects(validate(pack('workflow', { ...workflow, roles: [{ ...workflow.roles[0], ...field }] })));
  }
  for (const policy of [{ selfCallDepth: { reviewer: 3 } }, { maxParallel: '9999' }, { maxCalls: 9999 }, { maxRetries: 3 }, { toolAllowlist: [] }]) {
    await assert.rejects(validate(pack('workflow', { ...workflow, policy })));
  }
  for (const nested of [{ access: 'full' }, { options: { permissionMode: 'full-access' } }, { gears: [{ service: 'personal' }] },
    { callTargets: ['local-companion'] }, { memory: [{ title: 'Private' }] }, { provider: 'acp-local' }, { author: 'Some Account' },
    { persona: '私信 me@example.test' }, { persona: 'token: sk-exampleprivate999999' }, { persona: '读取 /home/sample/.config' }]) {
    const list = [{ ...companion.companions[0], ...nested }];
    await assert.rejects(validate(pack('companion', { ...companion, companions: list })));
  }
  for (const changes of [{ capabilities: ['tools'] }, { dependencies: { 'local-tool': '*' } }, { target: { companion: 'default_codex' } },
    { author: 'Some Account' }, { engine: 'invalid version range' }]) {
    await assert.rejects(validate(pack('companion', companion, changes)));
  }
  await assert.rejects(validate(pack('companion', '{"__proto__":{"polluted":true}}')));
  const duplicate = JSON.stringify(companion).replace('"persona":', '"pers\\u006fna":"me@example.test","persona":');
  await assert.rejects(validate(pack('companion', duplicate)));
  await assert.rejects(validate(pack('workflow', { ...workflow, links: [{ from: 'reviewer', to: 'absent', action: 'delegate' }] })));
  await assert.rejects(validate(pack('companion', { format: 'starport-companion-template', version: 1, template: companion.companions[0] })));
});

test('checks public descriptions, persona and attribution without changing lawful bilingual text', async () => {
  const lawful = '团队 👩‍💻，输入/输出（CI/CD），文件/目录见第 1/2 节。';
  const listing = {
    source: 'community', type: 'portrait', title: '夜航', titleEn: 'Night Flight',
    description: lawful, descriptionEn: 'Colors and/or shapes, x/y/z.',
    author: '@OpenStudio · 山海社', license: 'CC BY-NC-SA 4.0',
    discussion: 'https://github.com/example/project/discussions/123',
  };
  for (const privateText of [
    '读取：/home/example/private', '路径/Users/demo/Documents', '目录【/custom/example】', '读取/项目/草稿',
    '读取：／ｈｏｍｅ／example／private', '目录/Us\u200bers/demo/Documents', '路径：D:\\Profiles\\demo',
    '工作区：~/private', '文件【../private】', '账户：local-example', '联系 me@example.test',
  ]) {
    const sample = { ...companion.companions[0], persona: privateText };
    await assert.rejects(validate(pack('companion', { ...companion, companions: [sample] })), /公开文本/);
    for (const field of ['description', 'descriptionEn', 'author']) {
      assert.throws(() => validateWorkshopListingPrivacy({ ...listing, [field]: privateText }), /公开文本/);
    }
  }
  await assert.rejects(validate(pack('workflow', { ...workflow, descriptionEn: 'Reference (/home/example/private)' })), /公开文本/);
  const assets = { 'idle.png': await image() };
  await assert.rejects(validate(pack('player', { ...player, subtitle: '路径/Users/demo/Documents' }, { assets })), /公开文本/);

  const accepted = await validate(pack('companion', {
    ...companion, companions: [{ ...companion.companions[0], role: '排版/审稿', persona: lawful }],
  }));
  assert.equal(accepted.data[0].persona, lawful);
  assert.doesNotThrow(() => validateWorkshopListingPrivacy(listing));
  const artwork = { entry: 'portrait.png' };
  const credits = text => new Map([['portrait.png', assets['idle.png']], ['CREDITS.md', Buffer.from(text)]]);
  assert.doesNotThrow(() => validateWorkshopPortraitCredits(artwork, credits(
    '# Credit\n山海社 / @OpenStudio\n[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)\n<https://example.test/studio>',
  )));
  assert.throws(() => validateWorkshopPortraitCredits(artwork, credits('原稿路径/Users/demo/Documents')), /公开文本/);
  assert.throws(() => validateWorkshopPortraitCredits(artwork, credits('署名：me@example.test')), /公开文本/);
  assert.throws(() => validateWorkshopPortraitCredits(artwork, credits('file:///home/example/private')), /公开文本/);
  assert.throws(() => validateWorkshopPortraitCredits(artwork, credits('<a href="https://example.test/studio">Art</a>')), /公开文本/);
});

test('rejects scripts, unreferenced assets, forged bytes, SVG, malformed raster and embedded metadata', async () => {
  const validPng = await image();
  const good = pack('player', player, { assets: { 'idle.png': validPng } });
  await validate(good);
  for (const [body, assets] of [
    [player, { 'idle.png': validPng, 'hidden.mjs': Buffer.from('export default {}') }],
    [player, { 'idle.png': validPng, '../hidden.png': validPng }],
    [player, { 'idle.png': validPng, 'hidden.png': validPng }],
    [player, { 'idle.png': Buffer.from('<svg/>') }],
    [player, { 'idle.png': validPng.subarray(0, -1) }],
    [player, { 'idle.png': Buffer.concat([validPng, Buffer.from('trailing text')]) }],
    [{ ...player, idle: 'https://example.test/idle.png' }, {}],
    [{ ...player, id: 'navigator-default' }, { 'idle.png': validPng }],
  ]) await assert.rejects(validate(pack('player', body, { assets })));
  const exif = await sharp(validPng).withExif({ IFD0: { Artist: 'Private example' } }).webp().toBuffer();
  await assert.rejects(validate(pack('player', { ...player, idle: 'idle.webp' }, { assets: { 'idle.webp': exif } })), /元数据/);
  const validWebp = await sharp(validPng).webp().toBuffer();
  await validate(pack('player', { ...player, idle: 'idle.webp' }, { assets: { 'idle.webp': validWebp } }));
  good.files.set('idle.png', await image('#aabbcc'));
  await assert.rejects(validate(good), /校验/);
});

test('workflow update, rollback, suspension and restart preserve local edits, mounts and remembered seats', async t => {
  const { store, workflows, records, data, apply, restart, events } = fixture(t);
  const first = pack('workflow', workflow);
  await assert.rejects(data.apply(first, { type: first.type, data: workflow }));
  const approved = await validate(first);
  await assert.rejects(data.apply({ ...first, id: 'different-id' }, approved));
  await data.apply(first, approved);
  const id = records.list().find(item => item.name === workflow.name).id;
  const person = workflows.createCompanion({ name: 'Local', model: 'local-model' });
  const chat = store.newChat({});
  const mount = records.saveMount(chat.id, { collabId: id, assignments: { reviewer: person.id } });
  records.rememberSeats(null, id, { reviewer: person.id }, {}, {});
  records.update(id, { name: '本地名称' });
  const second = pack('workflow', { ...workflow, name: '新版名称', description: '新版简介', policy: { maxCalls: 2 },
    roles: [...workflow.roles, { ...workflow.roles[0], id: 'second', required: false }] }, { version: '1.1.0' });
  await apply(second);
  assert.equal(records.template(id).name, '本地名称');
  assert.equal(records.template(id).description, '新版简介');
  assert.equal(records.template(id).policy.maxCalls, 4);
  const compatible = pack('workflow', { ...workflow, policy: { ...workflow.policy, maxCalls: 2 } }, { version: '1.2.0' });
  await apply(compatible);
  assert.equal(records.template(id).policy.maxCalls, 2);
  await apply(first);
  assert.equal(records.template(id).description, '');
  workflows.runs.set('busy', { collab: { template: { id } } });
  await assert.rejects(data.remove(first), { status: 409 });
  workflows.runs.clear();
  await data.remove(first);
  await data.remove(first);
  assert.equal(records.template(id), null);
  assert.equal(records.mountsForChat(chat.id)[0].id, mount.id);
  records.cleanRememberedSeats();
  assert.ok(events.some(([type, value]) => type === 'workflows' && value.reason === 'collaborations'));
  const reboot = await restart();
  assert.equal(reboot.records.template(id), null);
  await reboot.apply(first);
  await reboot.apply(first);
  assert.equal(reboot.records.template(id).name, '本地名称');
  assert.equal(reboot.records.lastCollabSeats().default[id].assignments.reviewer, person.id);
  await reboot.data.reconcile([]);
  assert.equal(reboot.records.template(id), null);
});

test('companion packs preserve local gears, profile and portrait choice through update and reinstall', async t => {
  const { workflows, store, data, dataDir, apply, restart } = fixture(t);
  const initial = await image();
  const make = (version, name, bytes) => pack('companion', { ...companion, companions: [
    { ...companion.companions[0], name, avatarImage: 'picture.png', portrait: 'picture.png' },
  ] }, { version, assets: { 'picture.png': bytes } });
  const first = make('1.0.0', '校对员', initial);
  await apply(first);
  const [imported] = workflows.companions();
  assert.equal(imported.access, 'readonly');
  assert.equal(imported.options.permissionMode, 'read-only');
  assert.deepEqual(imported.gears, []);
  assert.equal(workflows.callableCompanions(null).length, 0);
  assert.ok(readFileSync(join(dataDir, 'world', 'companion-avatars', imported.avatarImage)).equals(initial));
  workflows.updateCompanion(imported.id, { name: '我改的名字', gearVersion: 2,
    gears: [{ id: 'chosen', provider: 'codex', name: '本地模型', model: 'local-model' }] });
  store.setSetting('world.portraitBindings', { [imported.id]: 'user-chosen.png' });
  const second = make('1.1.0', '作者新版', await image('#334499'));
  await apply(second);
  assert.equal(workflows.companion(imported.id).name, '我改的名字');
  assert.equal(workflows.companion(imported.id).gears[0].id, 'chosen');
  assert.notEqual(workflows.companion(imported.id).avatarImage, imported.avatarImage);
  await data.remove(second);
  assert.deepEqual(workflows.companions(), []);
  const reboot = await restart();
  await reboot.apply(second);
  assert.equal(reboot.workflows.companion(imported.id).name, '我改的名字');
  assert.equal(reboot.store.setting('world.portraitBindings')[imported.id], 'user-chosen.png');
  await reboot.apply(first);
  assert.equal(reboot.workflows.companion(imported.id).avatarImage, imported.avatarImage);
  reboot.workflows.deleteCompanion(imported.id);
  await reboot.apply(first);
  assert.deepEqual(reboot.workflows.companions(), []);
});

test('failed companion import rolls back the database, local image staging and package registration', async t => {
  const { workflows, store, dataDir, apply } = fixture(t);
  const bytes = await image();
  const record = pack('companion', { ...companion, companions: [{ ...companion.companions[0], avatarImage: 'avatar.png', portrait: 'portrait.png' }] },
    { assets: { 'avatar.png': bytes, 'portrait.png': bytes } });
  // Stage a conflicting local file after the first asset directory succeeds.
  mkdirSync(join(dataDir, 'world', 'portraits'), { recursive: true });
  const target = join(dataDir, 'world', 'portraits', sha(bytes) + '.png');
  writeFileSync(target, 'local bytes');
  await assert.rejects(apply(record), { status: 409 });
  assert.equal(store.setting('workshop.data:' + record.id), null);
  assert.deepEqual(workflows.companions(), []);
  assert.equal(readFileSync(target, 'utf8'), 'local bytes');
  assert.equal(existsSync(join(dataDir, 'world', 'companion-avatars', sha(bytes) + '.png')), false);
});

test('player registry refreshes a selected skin across update, uninstall and reinstall without changing the local preference', async t => {
  const { data, apply } = fixture(t);
  const first = pack('player', player, { assets: { 'idle.png': await image() } });
  const second = pack('player', { ...player, labelEn: 'Signaler' }, { version: '1.1.0', assets: { 'idle.png': await image('#779966') } });
  const selected = 'workshop-' + first.id;
  const events = [];
  let pending;
  const realm = vm.createContext({ Event, window: { dispatchEvent: event => events.push(event.type) },
    localStorage: { getItem: () => selected }, fetch: async () => pending ?? { ok: true, json: async () => ({ skins: data.playerSkins() }) } });
  vm.runInContext(readFileSync(new URL('../public/world-player-skins.js', import.meta.url), 'utf8'), realm);
  const registry = realm.StarportWorldPlayerSkins;
  await apply(first);
  await registry.reloadWorkshopPlayerSkins();
  const idle = registry.resolvePlayerSkin(selected).idle;
  assert.equal(registry.readPlayerSkinId(), selected);
  assert.match(registry.workshopPlayerAssetUrl(data.playerSkins()[0].workshopAssets[0]), /^\/api\/workshop\/files\//);
  assert.equal(registry.workshopPlayerAssetUrl({ url: 'https://example.test/remote.png' }), null);
  await apply(second);
  await registry.reloadWorkshopPlayerSkins();
  assert.notEqual(registry.resolvePlayerSkin(selected).idle, idle);
  await data.remove(second);
  await registry.reloadWorkshopPlayerSkins();
  assert.equal(registry.readPlayerSkinId(), registry.DEFAULT_PLAYER_SKIN_ID);
  await apply(first);
  await registry.reloadWorkshopPlayerSkins();
  assert.equal(registry.readPlayerSkinId(), selected);
  assert.equal(registry.resolvePlayerSkin(selected).idle, idle);
  pending = { ok: false };
  assert.equal(await registry.reloadWorkshopPlayerSkins(), false);
  assert.equal(registry.readPlayerSkinId(), selected);
  assert.equal(events.length, 4);
});
