import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import { bounds, checkPath, packZip, unpackZip } from '../src/workshop/archive.mjs';
import { openPackage, parseJson, signable, verifyCatalog, verifyItem, verifyManifest } from '../src/workshop/format.mjs';
import { chinaCatalog, mirrorName, originCatalog, WorkshopSources } from '../src/workshop/sources.mjs';
import { packageBytes } from '../scripts/workshop/pack.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const json = value => Buffer.from(JSON.stringify(value));
const status = (code, message) => ({ status: code, ...(message && { message }) });
const release = 'https://github.com/example/project/releases/download/v1.0.0/';
const definition = {
  id: 'focus-timer', type: 'plugin', version: '1.0.0', engine: '^0.4.0',
  entry: 'lib/main.mjs', dependencies: {}, capabilities: [], source: 'official',
  title: '计时器', titleEn: 'Timer', description: '测试用计时器', descriptionEn: 'Fixture timer',
  author: 'Fixture', license: 'MIT', discussion: 'https://github.com/example/project/discussions/1',
  url: release + 'timer.zip',
};
const payload = new Map([
  ['lib/main.mjs', Buffer.from('export default 0;\n')],
  ['README.txt', Buffer.from('Synthetic fixture.\n'.repeat(16))],
]);

function signingFixture() {
  const pairs = { official: generateKeyPairSync('ed25519'), catalog: generateKeyPairSync('ed25519') };
  const keys = Object.fromEntries(Object.entries(pairs).map(([name, pair]) =>
    [name, pair.publicKey.export({ type: 'spki', format: 'pem' })]));
  function signed(kind, value, signer) {
    return { ...value, signature: sign(null, signable(kind, value), pairs[signer].privateKey).toString('base64') };
  }
  const pkg = packageBytes(definition, payload);
  const item = signed('package', {
    ...definition, bytes: pkg.bytes.length, sha256: digest(pkg.bytes), manifestSha256: digest(pkg.metadata),
  }, 'official');
  const catalog = (items = [item], sequence = 12) => signed('catalog', { schema: 1, sequence, items }, 'catalog');
  return { keys, signed, pkg, item, catalog };
}

function zipFixture(entries = []) {
  return packZip(new Map([['starport.json', json({ schema: 1 })], ...entries]));
}

function centralEntries(zip) {
  const end = zip.length - 22;
  const entries = [];
  for (let central = zip.readUInt32LE(end + 16); central < end;) {
    const local = zip.readUInt32LE(central + 42);
    const length = zip.readUInt16LE(central + 28);
    const name = zip.toString('ascii', central + 46, central + 46 + length);
    entries.push({ name, central, local, body: local + 30 + length });
    central += 46 + length;
  }
  return entries;
}

function sourceFixture(routes, options = {}) {
  const calls = [];
  const sources = new WorkshopSources({
    preferChina: false, mirror: '', gitee: true, ...options,
    fetcher: async (url, init) => {
      calls.push({ url: url.href, init });
      const route = routes[url.href];
      if (!route) throw new TypeError('Fixture network unavailable');
      return route(init);
    },
  });
  return { sources, calls, urls: () => calls.map(call => call.url) };
}
const ok = bytes => () => new Response(bytes);
const redirect = location => () => new Response(null, { status: 302, headers: { location } });

test('an unpublished mirror is never contacted, even for a saved China preference', async () => {
  for (const source of ['auto', 'github', 'cn']) {
    const client = new WorkshopSources({ source, mirror: '', preferChina: true });
    assert.equal(client.hasMirror, false);
    assert.notEqual(client.source, 'cn');
    assert.deepEqual(client.locations(), [{ source: 'github', url: originCatalog }]);
    const file = { url: 'https://github.com/example/art/releases/download/v1/test.zip', sha256: 'a'.repeat(64) };
    assert.deepEqual(client.locations(file), [{ source: 'github', url: file.url }]);
  }
  const { sources, urls } = sourceFixture({}, { gitee: false });
  await assert.rejects(sources.get(null), status(503, /GitHub/));
  assert.deepEqual(urls(), [originCatalog]);
});

test('pack produces deterministic archives with compressed and stored files, and signed packages open intact', async () => {
  const { keys, item, pkg } = signingFixture();
  const reversed = packageBytes(definition, new Map([...payload].reverse()));
  assert.deepEqual(reversed.bytes, pkg.bytes);
  assert.equal(pkg.sha256, item.sha256);
  assert.equal(pkg.manifestSha256, item.manifestSha256);
  assert.equal(pkg.manifest.files[definition.entry], digest(payload.get(definition.entry)));
  assert.equal(verifyItem(item, keys), item);
  const opened = await openPackage(pkg.bytes, item);
  assert.deepEqual(opened.files, payload);
  assert.deepEqual(opened.manifest, pkg.manifest);
  assert.deepEqual(opened.metadata, pkg.metadata);

  const image = Buffer.from([1, 2, 3, 4]);
  const zip = zipFixture([['picture.webp', image], ['repeated.txt', Buffer.alloc(1024, 65)]]);
  const methods = Object.fromEntries(centralEntries(zip).map(({ name, local }) => [name, zip.readUInt16LE(local + 8)]));
  assert.equal(methods['picture.webp'], 0);
  assert.equal(methods['repeated.txt'], 8);
  assert.deepEqual((await unpackZip(zip)).get('picture.webp'), image);
});

test('packageBytes applies defaults when dependencies and capabilities are omitted', () => {
  const { dependencies, capabilities, ...minimal } = definition;
  const { manifest } = packageBytes(minimal, payload);
  assert.deepEqual(manifest.dependencies, dependencies);
  assert.deepEqual(manifest.capabilities, capabilities);
});

test('JSON and manifest validation enforce the text, identity and file table formats', () => {
  assert.deepEqual(parseJson(json({ title: '计时器' })), { title: '计时器' });
  assert.throws(() => parseJson(Buffer.from([0x22, 0xff, 0x22])), status(400, /UTF-8 JSON/));
  assert.throws(() => parseJson(Buffer.from('{')), status(400, /UTF-8 JSON/));
  assert.throws(() => parseJson(Buffer.from('{}'), 1), status(413));

  const { manifest } = packageBytes(definition, payload);
  for (const [change, reason] of [
    [{ schema: 2 }, /格式无效/],
    [{ unexpected: true }, /格式无效/],
    [{ id: 'world' }, /标识、类型或版本/],
    [{ id: 'con' }, /标识、类型或版本/],
    [{ type: 'unknown' }, /标识、类型或版本/],
    [{ version: '1.0.0+build' }, /标识、类型或版本/],
    [{ engine: 'latest' }, /标识、类型或版本/],
    [{ dependencies: { [definition.id]: '*' } }, /依赖或能力/],
    [{ capabilities: ['\u202e'] }, /依赖或能力/],
    [{ entry: 'lib/missing.mjs' }, /文件清单/],
    [{ entry: 'README.txt' }, /入口必须/],
    [{ files: { ...manifest.files, RECEIPT: 'invalid' } }, /文件清单/],
    [{ files: { ...manifest.files, 'receipt.json': 'a'.repeat(64) } }, /文件清单/],
    [{ files: { ...manifest.files, 'LIB/MAIN.MJS': 'a'.repeat(64) } }, /文件清单/],
  ]) assert.throws(() => verifyManifest({ ...manifest, ...change }), status(400, reason));

  const data = { ...definition, id: 'fixture-data', type: 'workflow', entry: 'data.json', source: 'community' };
  const files = new Map([['data.json', json({})]]);
  assert.equal(packageBytes(data, files).manifest.entry, 'data.json');
  assert.throws(() => packageBytes(data, new Map([...files, ...payload])), status(400, /不允许包含可执行代码/));
});

test('ZIP reader and writer reject unsafe paths and Windows name collisions', async () => {
  for (const name of ['../file.txt', '/file.txt', 'dir\\file.txt', 'C:/file.txt', 'a//b', 'a/./b',
    'a/../b', 'aux.txt', 'a/COM1.txt', 'a.txt:stream', 'a.txt.', 'a.txt ', '目录/a.txt',
    'a'.repeat(111), 'a/'.repeat(12) + 'b']) {
    assert.throws(() => checkPath(name), status(400, /不安全的文件路径/), name);
    assert.throws(() => zipFixture([[name, Buffer.alloc(0)]]), status(400, /不安全的文件路径/), name);
  }
  for (const names of [['Name.txt', 'name.TXT'], ['Folder', 'folder/a.txt'], ['FOLDER/a.txt', 'folder']]) {
    assert.throws(() => zipFixture(names.map(name => [name, Buffer.alloc(0)])), status(400, /重名|目录冲突/));
  }
  const zip = zipFixture([['safe/file.txt', Buffer.alloc(0)]]);
  const { central, local } = centralEntries(zip)[0];
  zip.write('../x/file.txt', local + 30, 'ascii');
  zip.write('../x/file.txt', central + 46, 'ascii');
  await assert.rejects(unpackZip(zip), status(400, /不安全的文件路径/));

  const duplicate = zipFixture(['alfa.txt', 'beta.txt'].map(name => [name, Buffer.alloc(0)]));
  const beta = centralEntries(duplicate).find(entry => entry.name === 'beta.txt');
  duplicate.write('ALFA.TXT', beta.local + 30, 'ascii');
  duplicate.write('ALFA.TXT', beta.central + 46, 'ascii');
  await assert.rejects(unpackZip(duplicate), status(400, /重名文件/));
});

test('ZIP reader rejects unsupported entry types and flags, inconsistent headers and damaged content', async () => {
  const base = zipFixture([['body.webp', Buffer.from([5, 6, 7])]]);
  const { central, local, body } = centralEntries(base)[0];
  for (const [name, change, reason] of [
    ['Unix symbolic link', zip => zip.writeUInt32LE(0xa1ff0000, central + 38)],
    ['Unix device', zip => zip.writeUInt32LE(0x21800000, central + 38)],
    ['Windows reparse point', zip => zip.writeUInt32LE(0x400, central + 38)],
    ['directory entry', zip => zip.writeUInt32LE(0x10, central + 38)],
    ['encryption', zip => { zip.writeUInt16LE(0x801, central + 8); zip.writeUInt16LE(0x801, local + 6); }],
    ['descriptor', zip => { zip.writeUInt16LE(0x808, central + 8); zip.writeUInt16LE(0x808, local + 6); }],
    ['mismatched local name', zip => { zip[local + 30] = 0x78; }],
    ['damaged content', zip => { zip[body] ^= 1; }, /文件校验失败/],
  ]) {
    const zip = Buffer.from(base);
    change(zip);
    await assert.rejects(unpackZip(zip), status(400, reason ?? /压缩包格式无效/), name);
  }
  await assert.rejects(unpackZip(base.subarray(0, -1)), status(400));
  await assert.rejects(unpackZip(packZip(new Map([['body.webp', Buffer.alloc(0)]]))), status(400, /starport\.json/));
});

test('ZIP enforces entry count, manifest, per-file and total limits before inflating, and bounds actual output', async () => {
  await assert.rejects(unpackZip(Buffer.alloc(bounds.zip + 1)), status(400, /压缩包格式无效/));
  const tooMany = zipFixture();
  tooMany.writeUInt16LE(bounds.count + 1, tooMany.length - 22 + 8);
  tooMany.writeUInt16LE(bounds.count + 1, tooMany.length - 22 + 10);
  await assert.rejects(unpackZip(tooMany), status(400, /压缩包格式无效/));
  assert.throws(() => packZip(new Map([['starport.json', Buffer.alloc(bounds.manifest + 1)]])), status(400));

  const compressed = () => zipFixture(Array.from({ length: 5 }, (_, index) =>
    [`file${index}.txt`, Buffer.alloc(1024, 65)]));
  function resized(sizeFor) {
    const zip = compressed();
    for (const { name, central, local } of centralEntries(zip)) {
      const size = sizeFor(name);
      if (size === undefined) continue;
      zip.writeUInt32LE(size, central + 24);
      zip.writeUInt32LE(size, local + 22);
    }
    return zip;
  }
  await assert.rejects(unpackZip(resized(name => name === 'starport.json' ? bounds.manifest + 1 : undefined)),
    status(413, /解压后过大/));
  await assert.rejects(unpackZip(resized(name => name === 'file0.txt' ? bounds.file + 1 : undefined)),
    status(413, /解压后过大/));
  const perFile = Math.floor(bounds.expanded / 5) + 1;
  assert.ok(perFile <= bounds.file);
  await assert.rejects(unpackZip(resized(name => name.startsWith('file') ? perFile : undefined)),
    status(413, /解压后过大/));
  await assert.rejects(unpackZip(resized(name => name === 'file0.txt' ? 64 : undefined)),
    status(400, /解压失败/));
});

test('package integrity independently binds the ZIP, manifest, identity and each file', async () => {
  const { keys, signed, pkg, item } = signingFixture();
  const changed = Buffer.from(pkg.bytes);
  changed[0] ^= 1;
  await assert.rejects(openPackage(changed, item), status(422, /包 SHA-256/));
  await assert.rejects(openPackage(pkg.bytes.subarray(0, -1), item), status(422, /包 SHA-256/));

  function rebuild(manifest, files = payload, itemChanges = {}) {
    const metadata = json(manifest);
    const bytes = packZip(new Map([['starport.json', metadata], ...files]));
    const listed = signed('package', { ...item, bytes: bytes.length, sha256: digest(bytes),
      manifestSha256: digest(metadata), ...itemChanges }, 'official');
    return openPackage(bytes, verifyItem(listed, keys));
  }
  await assert.rejects(rebuild({ ...pkg.manifest, version: '1.0.1' }, payload,
    { manifestSha256: item.manifestSha256 }), status(422, /清单 SHA-256/));
  await assert.rejects(rebuild({ ...pkg.manifest, version: '1.0.1' }), status(422, /清单与目录/));
  await assert.rejects(rebuild(pkg.manifest, new Map([[definition.entry, payload.get(definition.entry)]])),
    status(422, /未声明或缺失/));
  await assert.rejects(rebuild(pkg.manifest, new Map([...payload, ['extra.txt', Buffer.from('extra')]])),
    status(422, /未声明或缺失/));
  const changedFiles = new Map(payload).set('README.txt', Buffer.from('changed'));
  await assert.rejects(rebuild(pkg.manifest, changedFiles), status(422, /文件哈希/));
});

test('Ed25519 package and catalog signatures use pinned keys and separate domains', () => {
  const { keys, signed, item, catalog } = signingFixture();
  const document = catalog();
  assert.equal(verifyCatalog(document, keys, document.sequence), document);
  assert.equal(verifyCatalog(catalog(), keys, document.sequence - 1).sequence, document.sequence);
  assert.throws(() => verifyCatalog(document, keys, document.sequence + 1), status(409, /版本过旧/));
  assert.deepEqual(signable('catalog', { sequence: 2, schema: 1, items: [], signature: 'omitted' }),
    Buffer.from('StarPort/workshop/v1/catalog\n{"items":[],"schema":1,"sequence":2}'));
  assert.throws(() => verifyCatalog({ ...document, sequence: 13 }, keys), status(422, /目录签名/));
  assert.throws(() => verifyCatalog(signed('package', document, 'catalog'), keys), status(422, /目录签名/));
  assert.throws(() => verifyCatalog(signed('catalog', document, 'official'), keys), status(422, /目录签名/));
  assert.throws(() => verifyCatalog(catalog([{ ...item, bytes: item.bytes + 1 }]), keys), status(422, /包签名/));
  assert.throws(() => verifyItem(signed('catalog', item, 'official'), keys), status(422, /包签名/));
  assert.throws(() => verifyItem({ ...item, signature: 'invalid' }, keys), status(422, /包签名/));
  assert.throws(() => verifyItem({ ...item, title: '改动' }, keys), status(422, /包签名/));
});

test('catalog item policy rejects unreviewed plugins, duplicate IDs and duplicate default portraits', () => {
  const { keys, signed, item, catalog } = signingFixture();
  const community = signed('package', { ...item, id: 'fixture-plugin', source: 'community', reviewed: true }, 'catalog');
  assert.equal(verifyItem(community, keys), community);
  assert.throws(() => verifyItem(signed('package', community, 'official'), keys), status(422, /包签名/));
  assert.throws(() => verifyItem(signed('package', { ...community, reviewed: false }, 'catalog'), keys),
    status(403, /人工审核/));
  assert.throws(() => verifyItem(signed('package', { ...community, id: item.id }, 'catalog'), keys),
    status(400, /覆盖官方内容/));
  assert.throws(() => verifyCatalog(catalog([item, item]), keys), status(400, /重复条目/));
  const portrait = id => signed('package', { ...item, id, type: 'portrait', entry: 'portrait.webp',
    target: { companion: 'fixture', default: true } }, 'official');
  assert.equal(verifyCatalog(catalog([portrait('portrait-one')]), keys).items.length, 1);
  assert.throws(() => verifyCatalog(catalog([portrait('portrait-one'), portrait('portrait-two')]), keys),
    status(400, /多张默认立绘/));
  for (const url of ['http://github.com/example/project/releases/download/v1.0.0/timer.zip',
    release + 'timer.zip?extra=1', release + 'timer.webp', release.replace('github.com', 'example.test') + 'timer.zip']) {
    assert.throws(() => verifyItem({ ...item, url }, keys), status(400, /下载地址/), url);
  }
});

test('source selection respects regional preference, overrides and hash-addressed mirror paths', async () => {
  const { keys, item, pkg, catalog } = signingFixture();
  const mirror = 'https://mirror.example.test/workshop/';
  const mirrorPackage = mirror + 'packages/' + item.sha256 + '.zip';
  const preview = { url: release + 'timer.webp', bytes: 4, sha256: digest('test') };
  const mirrorPreview = mirror + 'previews/' + preview.sha256 + '.webp';
  assert.equal(mirrorName(item), 'packages/' + item.sha256 + '.zip');
  assert.equal(mirrorName(preview, true), 'previews/' + preview.sha256 + '.webp');
  const { sources, urls, calls } = sourceFixture({
    [originCatalog]: () => new Response(null, { status: 503 }),
    [mirror + 'catalog.json']: ok(json(catalog())),
    [mirrorPackage]: ok(pkg.bytes),
    [mirrorPreview]: ok('test'),
  }, { mirror });
  assert.deepEqual(sourceFixture({}, { preferChina: true }).sources.locations().map(x => x.url),
    [chinaCatalog, originCatalog]);
  assert.deepEqual(sourceFixture({}, { source: 'github', preferChina: true }).sources.locations().map(x => x.url),
    [originCatalog, chinaCatalog]);
  assert.deepEqual(sources.locations().map(x => x.url), [mirror + 'catalog.json', originCatalog]);
  // Keep the automatic selector enabled after making a previously successful primary unavailable.
  sources.activeSource = 'github';
  await sources.get(null, { validate: bytes => verifyCatalog(parseJson(bytes), keys) });
  assert.equal(sources.activeSource, 'cn');
  assert.deepEqual(await sources.get(item), pkg.bytes);
  assert.deepEqual(await sources.get(preview, { preview: true }), Buffer.from('test'));
  assert.deepEqual(urls(), [originCatalog, mirror + 'catalog.json', mirrorPackage, mirrorPreview]);
  for (const { init } of calls) {
    assert.equal(init.redirect, 'manual');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.referrerPolicy, 'no-referrer');
    assert.ok(init.signal instanceof AbortSignal);
  }
});

test('catalog fallback rejects rollback and tampering before changing the active source', async () => {
  const { keys, catalog } = signingFixture();
  const current = catalog();
  const validate = bytes => verifyCatalog(parseJson(bytes), keys, current.sequence);
  for (const [bad, error] of [[catalog(undefined, 11), status(409, /版本过旧/)],
    [{ ...current, sequence: 13 }, status(422, /目录签名/)]]) {
    const fallback = sourceFixture({ [originCatalog]: ok(json(bad)), [chinaCatalog]: ok(json(current)) });
    assert.deepEqual(await fallback.sources.get(null, { validate }), current);
    assert.deepEqual(fallback.urls(), [originCatalog, chinaCatalog]);
    assert.equal(fallback.sources.activeSource, 'cn');
    const offline = sourceFixture({ [originCatalog]: ok(json(bad)) });
    await assert.rejects(offline.sources.get(null, { validate }), error);
    assert.equal(offline.sources.activeSource, 'bundled');
  }
});

test('downloads allow same-origin and publisher CDN redirects and reject unsafe destinations and loops', async () => {
  const relativeHop = '/example/project/releases/download/v1.0.0/catalog.json';
  const firstHop = new URL(relativeHop, originCatalog).href;
  const cdn = 'https://release-assets.githubusercontent.com/fixture/catalog.json';
  const allowed = sourceFixture({
    [originCatalog]: redirect(relativeHop), [firstHop]: redirect(cdn), [cdn]: ok('catalog'),
  });
  assert.deepEqual(await allowed.sources.get(null), Buffer.from('catalog'));
  assert.deepEqual(allowed.urls(), [originCatalog, firstHop, cdn]);

  const giteeCdn = 'https://assets.gitee.com/fixture/catalog.json';
  const china = sourceFixture({ [chinaCatalog]: redirect(giteeCdn), [giteeCdn]: ok('catalog') }, { source: 'cn' });
  assert.deepEqual(await china.sources.get(null), Buffer.from('catalog'));
  assert.deepEqual(china.urls(), [chinaCatalog, giteeCdn]);

  for (const [target, expected] of [
    ['https://example.test/catalog.json', 403],
    ['https://release-assets.githubusercontent.com.example.test/catalog.json', 403],
    ['https://release-assets.githubusercontent.com:8443/catalog.json', 403],
    ['http://github.com/catalog.json', 400],
    ['https://fixture:fixture@github.com/catalog.json', 400],
  ]) {
    const blocked = sourceFixture({ [originCatalog]: redirect(target) });
    await assert.rejects(blocked.sources.get(null), status(expected), target);
    assert.deepEqual(blocked.urls(), [originCatalog, chinaCatalog], target);
  }
  const loop = sourceFixture({ [originCatalog]: redirect(originCatalog) });
  await assert.rejects(loop.sources.get(null), status(503));
  assert.deepEqual(loop.urls(), [...Array(5).fill(originCatalog), chinaCatalog]);
});

test('download limits check headers, streamed bytes, exact size and content before returning data', async () => {
  const file = { url: release + 'timer.zip', bytes: 4, sha256: digest('test') };
  let headerCancelled = false;
  let streamCancelled = false;
  const encoder = new TextEncoder();
  const streamed = new ReadableStream({
    start(stream) { stream.enqueue(encoder.encode('abc')); stream.enqueue(encoder.encode('def')); },
    cancel() { streamCancelled = true; },
  });
  const headerOnly = new ReadableStream({ cancel() { headerCancelled = true; } });
  for (const [respond, expected] of [
    [() => new Response(headerOnly, { headers: { 'content-length': '5' } }), 413],
    [() => new Response(streamed), 413],
    [ok('tes'), 422],
    [ok('oops'), 422],
  ]) {
    const fixture = sourceFixture({ [file.url]: respond });
    await assert.rejects(fixture.sources.get(file), status(expected));
    assert.equal(fixture.urls().length, 2);
  }
  assert.equal(headerCancelled, true);
  assert.equal(streamCancelled, true);

  const mirror = 'https://mirror.example.test/workshop/';
  const mirrorUrl = mirror + mirrorName(file);
  const fallback = sourceFixture({ [file.url]: ok('oops'), [mirrorUrl]: ok('test') }, { source: 'github', mirror });
  assert.deepEqual(await fallback.sources.get(file), Buffer.from('test'));
  assert.deepEqual(fallback.urls(), [file.url, mirrorUrl]);
});

test('a missing release is distinct from a connection failure, and a mirror miss still tries GitHub', async () => {
  const missing = () => new Response(null, { status: 404 });
  const absent = sourceFixture({ [originCatalog]: missing, [chinaCatalog]: missing });
  await assert.rejects(absent.sources.get(null), status(404, /在线目录/));
  const mixed = sourceFixture({ [originCatalog]: missing });
  await assert.rejects(mixed.sources.get(null), status(503, /无法连接/));
  const file = { url: release + 'test.zip', bytes: 4, sha256: digest('test') };
  const mirror = 'https://mirror.example.test/';
  const path = mirror + mirrorName(file);
  const fallback = sourceFixture({ [path]: missing, [file.url]: ok('test') }, { mirror, preferChina: true });
  assert.deepEqual(await fallback.sources.get(file), Buffer.from('test'));
  assert.deepEqual(fallback.urls(), [path, file.url]);
  const unavailable = sourceFixture({ [path]: missing, [file.url]: missing }, { mirror });
  await assert.rejects(unavailable.sources.get(file), status(404, /没有这个版本/));
});

test('network and stream failures fall back, and cancellation stops further attempts', async () => {
  const broken = () => new Response(new ReadableStream({
    pull(stream) { stream.error(new TypeError('Fixture stream interrupted')); },
  }));
  for (const routes of [{}, { [originCatalog]: broken }]) {
    const offline = sourceFixture(routes);
    await assert.rejects(offline.sources.get(null), status(503, /无法连接/));
    assert.deepEqual(offline.urls(), [originCatalog, chinaCatalog]);
  }
  const fallback = sourceFixture({ [originCatalog]: broken, [chinaCatalog]: ok('catalog') });
  assert.deepEqual(await fallback.sources.get(null), Buffer.from('catalog'));
  assert.deepEqual(fallback.urls(), [originCatalog, chinaCatalog]);

  const before = sourceFixture({});
  await assert.rejects(before.sources.get(null, { signal: AbortSignal.abort() }), status(503, /已取消/));
  assert.deepEqual(before.urls(), []);
  const controller = new AbortController();
  const during = sourceFixture({ [originCatalog]: ({ signal }) => {
    controller.abort();
    signal.throwIfAborted();
  } });
  await assert.rejects(during.sources.get(null, { signal: controller.signal }), status(503, /已取消/));
  assert.deepEqual(during.urls(), [originCatalog]);
  assert.equal(during.calls[0].init.signal.aborted, true);
});
