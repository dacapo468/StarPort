import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { legacyAvatarHashes, seedBuiltinCompanionAvatars } from '../src/world-companion-avatars.mjs';
import { WorldRealm } from '../src/plugins/world.mjs';

const companionPath = new URL('../public/world/companion-avatars/', import.meta.url);
const companions = ['chatgpt', 'claude', 'deepseek', 'gemini', 'glm', 'grok', 'hunyuan', 'kimi', 'minimax', 'qwen']
  .map(id => id + '.png');
const players = ['navigator-female.png', 'navigator-male.png'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

test('built-in avatar libraries contain exactly 12 square RGBA PNGs with transparent corners', async () => {
  // `default/` holds the small copies that a checkout shows without a download.
  const entries = await readdir(companionPath, { withFileTypes: true });
  assert.deepEqual(entries.filter(entry => entry.isFile()).map(entry => entry.name).sort(), ['LICENSE.txt', ...companions]);
  const playerPath = new URL('../public/world/player-avatars/', import.meta.url);
  assert.deepEqual((await readdir(playerPath)).filter(name => name.endsWith('.png')).sort(), players);
  for (const [directory, names] of [[companionPath, companions], [playerPath, players]]) {
    for (const name of names) {
      const bytes = await readFile(new URL(name, directory));
      const image = sharp(bytes);
      const { format, width, height, channels, hasAlpha } = await image.metadata();
      assert.deepEqual([format, width, height, channels, hasAlpha], ['png', 256, 256, 4, true], name);
      assert.equal(bytes[25], 6, name); // PNG IHDR color type 6 is truecolor with alpha.
      const pixels = await image.raw().toBuffer();
      for (const [x, y] of [[0, 0], [255, 0], [0, 255], [255, 255]]) {
        assert.equal(pixels[(y * width + x) * 4 + 3], 0, name);
      }
    }
  }
});

test('world startup seeds a clean directory and preserves custom and current images across restarts', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-avatar-seed-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const seed = () => WorldRealm.prototype.seedBuiltinCompanionAvatars.call({ companionAvatarsDir: dir });
  seed();
  assert.deepEqual((await readdir(dir)).sort(), companions);
  for (const name of companions) {
    assert.deepEqual(await readFile(join(dir, name)), await readFile(new URL(name, companionPath)), name);
  }
  const preserved = new Map();
  const custom = await sharp({
    create: { width: 32, height: 32, channels: 4, background: '#7855ae' },
  }).png().toBuffer();
  await writeFile(join(dir, 'chatgpt.png'), custom);
  for (const name of companions) {
    const file = join(dir, name);
    await utimes(file, 1700000000, 1700000000);
    preserved.set(name, [await readFile(file), (await stat(file)).mtimeMs]);
  }
  seed();
  seed();
  for (const [name, expected] of preserved) {
    const file = join(dir, name);
    assert.deepEqual([await readFile(file), (await stat(file)).mtimeMs], expected, name);
  }
});

test('migration replaces multiple generations by filename and fingerprint', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-avatar-migration-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const destination = join(dir, 'companion-avatars');
  await mkdir(destination);
  const source = fileURLToPath(companionPath);
  const oldVersions = ['old first revision', 'old second revision'];
  const known = { 'claude.png': oldVersions.map(hash) };
  const claude = join(destination, 'claude.png');
  const deepseek = join(destination, 'deepseek.png');
  const current = await readFile(new URL('claude.png', companionPath));
  await writeFile(deepseek, oldVersions[0]);
  await utimes(deepseek, 1700000000, 1700000000);
  const untouched = (await stat(deepseek)).mtimeMs;
  for (const version of oldVersions) {
    await writeFile(claude, version);
    seedBuiltinCompanionAvatars(source, destination, known);
    assert.deepEqual(await readFile(claude), current);
  }
  assert.equal(await readFile(deepseek, 'utf8'), oldVersions[0]);
  assert.equal((await stat(deepseek)).mtimeMs, untouched);
  assert.deepEqual((await readdir(destination)).sort(), companions);
});

test('the read-only production allowlist covers every legacy revision and excludes current avatars', async () => {
  const firstChibi = {
    'chatgpt.png': 'a3bcc76b36dc7089823fa7e8f05e8068f60121c2200bf1813bc46db3beb57967',
    'claude.png': 'ec00287d2f3a0603d9bd82885dc9954bb31cce49be66c8639030ac74f8fc6688',
    'deepseek.png': '4b138cf157e43d849ad78d52154576b711157de5a590f343f522c4bd2bc4a286',
    'gemini.png': '5f2cb0e1a495f66c7556de72f66965d2c7bd54b41a29e5368d348b436cd34fa8',
    'glm.png': '9480db6e7f8a51b96da46b03c6c2ac4a12d1e980adef4fd82e0a638fafe39d8c',
    'grok.png': '2cc2aba58021d1d01357146eb904c0025a26e9392b56c539542914322e71adb8',
    'hunyuan.png': '9110a0f364e5439ed29268db81079eb14fe4ceb28b4bf0aa8bd37f49076a50e5',
    'kimi.png': 'ac2d65dfc26aaa81fd48d7c6aa97115f275464617e07727484ec7f5b53e773c5',
    'minimax.png': 'a81cdcc3fb764858ffe27c0f5f7731a54bc6fd0ae5e90e37b2f527d4f9f126f2',
    'qwen.png': '0723a5ac6449754b462746afb8065f1a2f3cd9d750717654e0f0e9dc86bbbda9',
  };
  assert.deepEqual(Object.keys(legacyAvatarHashes).sort(), companions);
  assert.ok(Object.isFrozen(legacyAvatarHashes));
  const allHashes = Object.values(legacyAvatarHashes).flat();
  const unique = new Set(allHashes);
  assert.equal(allHashes.length, 32);
  assert.equal(unique.size, 32);

  const adultPairs = [];
  for (const name of companions) {
    const revisions = legacyAvatarHashes[name];
    assert.ok(Object.isFrozen(revisions), name);
    assert.ok(revisions.includes(firstChibi[name]), `missing first chibi hash for ${name}`);
    for (const revision of revisions) {
      if (revision !== firstChibi[name]) adultPairs.push(`${name}:${revision}`);
    }
    const current = hash(await readFile(new URL(name, companionPath)));
    assert.ok(!unique.has(current), `current avatar is marked for migration: ${name}`);
  }
  // Pin the 22 verified adult filename-and-hash pairs in sorted order.
  assert.equal(adultPairs.length, 22);
  assert.equal(hash(adultPairs.sort().join('\n')), '0ee62d18476a6eeffe2a497c39bb779465a28f5d18c93678f8ab82bb742af89c');
});
