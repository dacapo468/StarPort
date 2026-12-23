import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { compileIndex, validateGraph, validateProposal } from '../scripts/workshop/index.mjs';
import { prepareMirror, verifyRemote } from '../scripts/workshop/mirror.mjs';
import { canonical, verifyCatalog } from '../src/workshop/format.mjs';
import { sha256 } from '../src/workshop/archive.mjs';
import { mirrorName, WorkshopSources } from '../src/workshop/sources.mjs';
import { publisher } from './fixtures/workshop.mjs';

async function indexFixture(t) {
  const p = publisher(), root = await mkdtemp(join(tmpdir(), 'starport-index-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 4 }));
  async function put(path, bytes) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), Buffer.isBuffer(bytes) ? bytes : JSON.stringify(bytes));
  }
  const list = async (packet, extra = {}) => {
    const { signature, reviewed, ...clean } = packet;
    const listing = { ...clean, ...extra };
    await put('community/' + listing.id + '.json', listing);
    return listing;
  };
  async function review(item) {
    const { id, version, sha256: digest } = item;
    await put('reviews/' + id + '.json', { by: 'dacapo468', version, id, sha256: digest, listingSha256: sha256(canonical(item)) });
  }
  const sources = new WorkshopSources({ mirror: 'http://127.0.0.1:3000/', fetcher: url => {
    const bytes = p.packets.get(url.pathname);
    if (!bytes) throw Error('unknown fixture');
    return new Response(bytes);
  } });
  const previous = p.catalog([]);
  const build = options => compileIndex({ root, keys: p.keys, previous, sources, sequence: 2, ...options });
  await put('keys.json', p.keys);
  return { p, root, put, list, review, build };
}

test('the index rejects self-approval, changed metadata, private paths and missing owner review', async t => {
  const { p, put, list, review, build } = await indexFixture(t);
  const packet = p.release({}, new Map([['main.mjs', Buffer.from("throw Error('author code must never execute')")]]));
  const name = 'community/' + packet.id + '.json';
  const proposed = new Set([name]);
  const signKey = p.privateKey;
  await list(packet, { reviewed: true });
  await assert.rejects(build({ proposed }), /Authors cannot/);
  await list(packet, { signature: packet.signature });
  await assert.rejects(build({ proposed }), /Authors cannot/);
  await list(packet, { title: '读取：/home/example/private' });
  await assert.rejects(build({ proposed }), /公开文本/);
  const clean = await list(packet);
  const candidate = await build({ proposed });
  assert.ok(!candidate.signature && !candidate.items[0].reviewed);
  assert.throws(() => verifyCatalog(candidate, p.keys), /签名/);
  await assert.rejects(build({ proposed, signKey }), /cannot sign/);
  await assert.rejects(build({ signKey }), { code: 'ENOENT' });
  await review(clean);
  const doc = await build({ signKey });
  assert.equal(verifyCatalog(doc, p.keys).items[0].reviewed, true);
  await list(packet, { description: 'changed after review' });
  await assert.rejects(build({ signKey }), /approval/);
  await list(packet);
  await put('keys.json', publisher().keys);
  await assert.rejects(build({ signKey }), /Unrecognized/);
});

test('an update keeps the published catalog order and appends new packages', async t => {
  const { p, put, build } = await indexFixture(t);
  const release = (id, version) => p.release({ id, version, source: 'official' },
    new Map([['main.mjs', Buffer.from('export default ' + JSON.stringify(id + version))]]));
  const previous = p.catalog([release('latex', '1.0.0'), release('citation-check', '1.0.0')], 1);
  await Promise.all([previous.items[0], release('citation-check', '1.1.0'), release('edge-bridge', '1.0.0')]
    .map(item => put('official/' + item.id + '.json', item)));
  const doc = await build({ previous });
  assert.deepEqual(doc.items.map(item => item.id + '@' + item.version), ['latex@1.0.0', 'citation-check@1.1.0', 'edge-bridge@1.0.0']);
});

test('public data validation includes credit files, even when the image itself is valid', async t => {
  const { p, list, build } = await indexFixture(t);
  const image = await sharp({ create: { width: 10, height: 16, channels: 3, background: '#404080' } }).png().toBuffer();
  const item = { type: 'portrait', id: 'constellation', target: { companion: 'default_chatgpt' }, entry: 'picture.png' };
  const entry = text => p.release(item, new Map([[item.entry, image], ['LICENSE.txt', Buffer.from(text)]]));
  await list(entry('路径/Users/example/secret'));
  await assert.rejects(build({}), /公开文本/);
  await list(entry('Example, CC BY 4.0 https://creativecommons.org/licenses/by/4.0/'));
  assert.equal((await build({ signKey: p.privateKey })).items.length, 1);
});

test('immutable published versions and dependency graphs block substitution, cycles and missing packages', () => {
  const p = publisher();
  const old = p.release();
  const next = p.release({ version: '1.0.1' });
  assert.doesNotThrow(() => validateGraph([next], [old]));
  assert.throws(() => validateGraph([old], [next]), /downgrade/);
  assert.throws(() => validateGraph([{ ...old, sha256: next.sha256 }], [old]), /replace/);
  assert.throws(() => validateGraph([old, old]), /Duplicate/);
  const a = p.release({ id: 'north', dependencies: { south: '^1.0.0' } });
  const b = p.release({ id: 'south', dependencies: { north: '^1.0.0' } });
  assert.throws(() => validateGraph([a]), /Missing/);
  assert.throws(() => validateGraph([a, b]), /Circular/);
});

test('an author PR cannot edit review records or the checker itself', async t => {
  const { p, root, put, list, review } = await indexFixture(t);
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'core.hooksPath=.hooks-disabled',
    '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', ...args],
  { windowsHide: true, encoding: 'utf8' }).trim();
  const commit = () => { git('add', '.'); git('commit', '-qm', 'fixture'); return git('rev-parse', 'HEAD'); };
  git('init', '-q');
  const base = commit();
  const one = await list(p.release());
  commit();
  assert.deepEqual(validateProposal(base, root), new Set(['community/' + one.id + '.json']));
  await review(one);
  commit();
  assert.throws(() => validateProposal(base, root), /community/);
  const after = git('rev-parse', 'HEAD');
  await put('.github/workflows/check.yml', {});
  commit();
  assert.throws(() => validateProposal(after, root), /community/);
});

test('static and Gitee layouts serve identical verified bytes; the mirror check never uses another origin', async t => {
  const { p, root, put, list, review, build } = await indexFixture(t);
  const item = await list(p.release({ title: 'A & B' }));
  await review(item);
  const doc = await build({ signKey: p.privateKey, saveAsset: (path, bytes) => put('signed/' + path, bytes) });
  await put('signed/catalog.json', doc);
  const out = join(root, 'mirror');
  const result = await prepareMirror({ source: join(root, 'signed'), out, keys: p.keys });
  assert.deepEqual(result, { packages: 1, files: 2, releases: 2 });
  const github = new WorkshopSources({ source: 'github', mirror: '' });
  const cn = new WorkshopSources({ source: 'cn', mirror: '', gitee: true });
  assert.equal(github.locations(item)[0].url, item.url);
  for (const record of [item, null]) {
    const url = new URL(cn.locations(record)[0].url);
    assert.equal(url.hostname, 'gitee.com');
    const path = url.pathname.split('/').slice(-2);
    const name = record ? mirrorName(record) : 'catalog.json';
    assert.deepEqual(await readFile(join(out, 'gitee', ...path)), await readFile(join(out, 'site', name)));
  }
  assert.match(await readFile(join(out, 'site/index.html'), 'utf8'), /A &amp; B/);
  const zip = '/' + mirrorName(item);
  let corrupt = false;
  const server = createServer((req, res) => {
    if (req.url === '/catalog.json') return res.end(JSON.stringify(doc));
    if (req.url === zip) return res.end(corrupt ? Buffer.alloc(item.bytes) : p.packets.get(zip));
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const check = () => verifyRemote({ source: 'cn', mirror: 'http://127.0.0.1:' + server.address().port + '/', keys: p.keys, minimum: 2 });
  assert.deepEqual(await check(), { source: 'cn', packages: 1, sequence: 2 });
  corrupt = true;
  await assert.rejects(check(), /SHA-256/);
});
