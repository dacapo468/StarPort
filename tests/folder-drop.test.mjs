import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { browseFolders, droppedName, fetchImage, moveDropped, receiveFile } from '../src/folders.mjs';

const temp = () => mkdtemp(join(tmpdir(), 'starport-drop-'));
const described = async path => { const info = await stat(path); return { size: info.size, lastModified: Math.floor(info.mtimeMs) }; };

test('the folder browser lists files by name next to folders', async () => {
  const root = await temp();
  await mkdir(join(root, 'sub'));
  await writeFile(join(root, 'b.txt'), 'b');
  await writeFile(join(root, 'a 10.png'), 'a');
  await writeFile(join(root, 'a 9.png'), 'a');
  const result = await browseFolders(root, root, async () => []);
  assert.deepEqual(result.folders.map(f => f.name), ['sub']);
  assert.deepEqual(result.files, [{ name: 'a 9.png' }, { name: 'a 10.png' }, { name: 'b.txt' }]);
  assert.equal(result.fileCount, 3);
});

test('dropped names lose path parts and reserved characters', () => {
  assert.equal(droppedName('..\\..\\evil.txt'), 'evil.txt');
  assert.equal(droppedName('a/b:c?.png'), 'b_c_.png');
  assert.equal(droppedName('CON.txt'), '_CON.txt');
  assert.equal(droppedName('trailing. . '), 'trailing');
  assert.equal(droppedName('   ', '图片'), '图片');
  assert.ok(droppedName('x'.repeat(300) + '.markdown').endsWith('.markdown'));
});

test('a received copy never overwrites, and a failed one leaves nothing behind', async () => {
  const root = await temp();
  await writeFile(join(root, 'note.txt'), 'old');
  const saved = await receiveFile(root, 'note.txt', Readable.from([Buffer.from('new')]));
  assert.equal(saved.name, 'note (2).txt');
  assert.equal(await readFile(join(root, 'note.txt'), 'utf8'), 'old');
  assert.equal(await readFile(saved.path, 'utf8'), 'new');
  await assert.rejects(() => receiveFile(root, 'big.bin', Readable.from([Buffer.alloc(8), Buffer.alloc(8)]), 10), /超过/);
  assert.deepEqual((await readdir(root)).sort(), ['note (2).txt', 'note.txt']);
});

test('a dropped file is moved from the one folder it was found in, otherwise left to be copied', async () => {
  const root = await temp(), from = join(root, 'explorer'), other = join(root, 'other'), target = join(root, 'target');
  await Promise.all([mkdir(from), mkdir(other), mkdir(target)]);
  await writeFile(join(from, 'photo.png'), 'pixels');
  await writeFile(join(target, 'photo.png'), 'taken');
  const photo = { name: 'photo.png', ...(await described(join(from, 'photo.png'))) };
  const sources = async () => [from, other];

  // Same name but a different size or time is a different file: not touched.
  const { results: [wrongSize, wrongTime] } = await moveDropped(target, [{ ...photo, size: 1 }, { ...photo, lastModified: photo.lastModified - 60000 }], { sources });
  assert.equal(wrongSize.status, 'unmatched');
  assert.equal(wrongTime.status, 'unmatched');

  const { results: [moved] } = await moveDropped(target, [photo], { sources });
  assert.equal(moved.status, 'moved');
  assert.equal(moved.name, 'photo (2).png');
  assert.equal(await readFile(join(target, 'photo (2).png'), 'utf8'), 'pixels');
  assert.equal(await readFile(join(target, 'photo.png'), 'utf8'), 'taken');
  await assert.rejects(() => stat(join(from, 'photo.png')));

  // Two identical candidates are ambiguous, so neither is moved.
  const when = new Date('2026-01-02T03:04:05Z');
  for (const dir of [from, other]) { await writeFile(join(dir, 'twin.txt'), 'same'); await utimes(join(dir, 'twin.txt'), when, when); }
  const twin = { name: 'twin.txt', ...(await described(join(from, 'twin.txt'))) };
  const { results: [ambiguous] } = await moveDropped(target, [twin], { sources });
  assert.equal(ambiguous.status, 'unmatched');
  assert.equal(await readFile(join(other, 'twin.txt'), 'utf8'), 'same');

  // Dropping a file into the folder it already sits in changes nothing.
  const { results: [same] } = await moveDropped(from, [twin], { sources: async () => [from] });
  assert.equal(same.status, 'same');
  const { results: [escaped] } = await moveDropped(target, [{ ...twin, name: '../other/twin.txt' }], { sources });
  assert.equal(escaped.status, 'unmatched');
});

test('web images are saved only when the response really is an image', async () => {
  const root = await temp();
  const reply = (type, body = 'img') => async () => new Response(body, { headers: { 'content-type': type } });
  const saved = await fetchImage(root, 'https://example.test/a/cat?size=2', { fetcher: reply('image/png') });
  assert.equal(saved.name, 'cat.png');
  assert.equal(await readFile(saved.path, 'utf8'), 'img');
  const named = await fetchImage(root, 'https://example.test/dog.jpeg', { fetcher: reply('image/jpeg') });
  assert.equal(named.name, 'dog.jpeg');
  await assert.rejects(() => fetchImage(root, 'https://example.test/page', { fetcher: reply('text/html') }), /不是图片/);
  await assert.rejects(() => fetchImage(root, 'file:///C:/secret.png', { fetcher: reply('image/png') }), /地址无效/);
  await assert.rejects(() => fetchImage(root, 'https://example.test/x.png', { fetcher: async () => new Response('', { status: 404 }) }), /404/);
});
