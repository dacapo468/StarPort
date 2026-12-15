import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { createHub } from '../src/server.mjs';
import { getCustomUserName, readAvatar, updateUserProfile, userProfile } from '../src/user-profile.mjs';
import { Store } from '../src/storage.mjs';

const images = {
  png: 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAEUlEQVR4nGP8zwACTGASRgEAFEABBVDVLjgAAAAASUVORK5CYII=',
  gif: 'R0lGODdhAgADAIEAAP8AAAAAAAAAAAAAACwAAAAAAgADAAAIBgABCBwYEAA7',
  webp: 'UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoCAAMAAUAmJaACdLoB+AADsAD+8ut//NgVzXPv9//S4P0uD9Lg/9KQAAA=',
  jpeg: '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAADAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDi6KKK+ZP3E//Z',
};

async function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-profile-'));
  const hub = createHub({ port: 0, mobilePort: 0, dataDir,
    registry: { list: async () => [], resolve: () => null, record() {}, probe: async () => ({}) } });
  t.after(async () => { await hub.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + await hub.listen();
  const request = (path = '', method = 'GET', data) => fetch(base + '/api/user-profile' + path, {
    method, headers: { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  return { request, dataDir, base };
}

test('user profile revisions protect concurrent editors and persist normalized names', async t => {
  const { request, dataDir } = await fixture(t);
  assert.deepEqual(await (await request()).json(), { name: '', revision: 0, avatarUrl: '' });
  assert.equal((await request('', 'PATCH', { name: 'x' })).status, 400);
  const results = await Promise.all(['  月  ', 'Nova'].map(name => request('', 'PATCH', { name, revision: 0 })));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  const profile = await (await request()).json();
  assert.ok(['月', 'Nova'].includes(profile.name));
  assert.equal(profile.revision, 1);
  const reader = new Store(join(dataDir, 'hub.sqlite'));
  try {
    assert.equal(getCustomUserName(reader), profile.name);
    for (const name of ['a\nb', 'x'.repeat(65)]) assert.equal((await request('', 'PATCH', { name, revision: 1 })).status, 400);
    assert.deepEqual(await (await request('', 'PATCH', { name: ' User ', revision: 1 })).json(), { name: '', revision: 2, avatarUrl: '' });
    assert.equal(getCustomUserName(reader), '');
  } finally { reader.close(); }
});

test('authenticated raster uploads atomically replace the current file across four formats', async t => {
  const { request, dataDir, base } = await fixture(t);
  let profile = { revision: 0, avatarUrl: '' };
  for (const [format, dataBase64] of Object.entries(images)) {
    const prev = profile;
    const result = await request('/avatar', 'POST', { name: 'Luna', dataBase64, revision: prev.revision });
    assert.equal(result.status, 200, format);
    profile = await result.json();
    assert.equal(profile.name, 'Luna');
    assert.notEqual(profile.avatarUrl, prev.avatarUrl);
    if (prev.avatarUrl) assert.equal((await request(prev.avatarUrl.replace('/api/user-profile', ''))).status, 404);
    assert.equal((await fetch(base + profile.avatarUrl)).status, 401);
    const asset = await request('/avatar');
    assert.equal(asset.headers.get('content-type'), 'image/' + format);
    assert.equal(asset.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await asset.arrayBuffer()), Buffer.from(dataBase64, 'base64'));
    assert.equal(readdirSync(join(dataDir, 'user-profile')).length, 1);
  }
  assert.equal((await request('/avatar', 'DELETE', { revision: 0 })).status, 409);
  const giant = Buffer.from(images.png, 'base64');
  giant.writeUInt32BE(4097, 16);
  for (const invalid of ['abc!', Buffer.from('<svg/>').toString('base64'), giant.toString('base64'), images.jpeg.slice(0, 80), images.webp.slice(0, 24)]) {
    assert.equal((await request('/avatar', 'POST', { dataBase64: invalid, revision: profile.revision })).status, 400);
  }
  assert.equal((await request('/avatar', 'POST', { dataBase64: Buffer.alloc(4 * 1024 * 1024 + 1).toString('base64'), revision: profile.revision })).status, 413);
  assert.deepEqual(await (await request()).json(), profile);
  assert.equal((await request('/avatar', 'DELETE', { name: '用户', revision: profile.revision })).status, 200);
  assert.equal((await request('/avatar')).status, 404);
  assert.deepEqual(readdirSync(join(dataDir, 'user-profile')), []);
});

test('invalid raster payloads with intact image headers cannot replace the previous avatar', async t => {
  const { request, dataDir } = await fixture(t);
  const accepted = await request('/avatar', 'POST', { name: 'Alan', revision: 0, dataBase64: images.png });
  assert.equal(accepted.status, 200);
  const saved = await accepted.json();
  const files = readdirSync(join(dataDir, 'user-profile'));
  const corrupt = Object.fromEntries(Object.entries(images).map(([type, value]) => [type, Buffer.from(value, 'base64')]));
  const idat = corrupt.png.indexOf('IDAT'), length = corrupt.png.readUInt32BE(idat - 4);
  corrupt.png.fill(0xff, idat + 4, idat + 4 + length);
  corrupt.png.writeUInt32BE(crc32(corrupt.png.subarray(idat, idat + 4 + length)), idat + 4 + length);
  const sos = corrupt.jpeg.indexOf(Buffer.from([255, 218]));
  corrupt.jpeg[sos + 6] = 0xee; // Unknown entropy coding tables in an otherwise intact scan.
  corrupt.gif[corrupt.gif.indexOf(0x2c, 13) + 10] = 14; // Impossible LZW code width.
  corrupt.webp.fill(0xff, 30); // Retain RIFF, chunk size, key-frame signature and dimensions.
  for (const [type, bytes] of Object.entries(corrupt)) {
    const result = await request('/avatar', 'POST', { name: 'Changed', revision: saved.revision, dataBase64: bytes.toString('base64') });
    assert.equal(result.status, 400, type);
  }
  assert.deepEqual(await (await request()).json(), saved);
  assert.deepEqual(readdirSync(join(dataDir, 'user-profile')), files);
  assert.deepEqual(Buffer.from(await (await request('/avatar')).arrayBuffer()), Buffer.from(images.png, 'base64'));
});

test('avatar presets persist only whitelisted paths and clear uploaded files after commit', async t => {
  const { request, dataDir, base } = await fixture(t);
  const uploaded = await request('/avatar', 'POST', { revision:0, dataBase64:images.png });
  const profile = await uploaded.json();
  for (const preset of ['made-up','constructor','/world/player-avatars/navigator-female.png',null]) {
    assert.equal((await request('/avatar','POST',{revision:1,preset})).status,400);
  }
  assert.equal((await request('/avatar','POST',{revision:1,preset:'navigator-female',dataBase64:images.png})).status,400);
  assert.equal((await request('/avatar','POST',{revision:0,preset:'navigator-female'})).status,409);
  assert.deepEqual(await (await request()).json(),profile);
  const female = { name:'Nova',revision:2,avatarUrl:'/world/player-avatars/navigator-female.png' };
  assert.deepEqual(await (await request('/avatar','POST',{revision:1,name:'Nova',preset:'navigator-female'})).json(),female);
  assert.deepEqual(await (await request()).json(),female);
  assert.equal((await fetch(base+female.avatarUrl)).status,200);
  assert.equal((await request('/avatar')).status,404);
  assert.deepEqual(readdirSync(join(dataDir,'user-profile')),[]);
  const companion = { name:'Nova',revision:3,avatarUrl:'/world/companion-avatars/chatgpt.png' };
  assert.deepEqual(await (await request('/avatar','POST',{revision:2,preset:'companion:codex'})).json(),companion);
  const reset = { name:'Nova',revision:4,avatarUrl:'' };
  assert.deepEqual(await (await request('/avatar','DELETE',{revision:3})).json(),reset);
  assert.deepEqual(await (await request('/avatar','POST',{revision:4,preset:'navigator-male'})).json(),reset);
});

test('an interrupted settings write leaves the old avatar intact and removes the staged file', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'starport-profile-rollback-'));
  const store = new Store(join(dir, 'hub.sqlite'));
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const profile = await updateUserProfile(store, dir, 'upload', { revision: 0, dataBase64: images.png });
  const files = readdirSync(join(dir, 'user-profile'));
  store.db.exec("CREATE TRIGGER reject_profile BEFORE INSERT ON settings BEGIN SELECT RAISE(ABORT, 'fixture'); END");
  await assert.rejects(updateUserProfile(store, dir, 'upload', { revision: profile.revision, dataBase64: images.gif }), /fixture/);
  assert.deepEqual(userProfile(store), profile);
  assert.deepEqual(readAvatar(store, dir, null).bytes, Buffer.from(images.png, 'base64'));
  assert.deepEqual(readdirSync(join(dir, 'user-profile')), files);
});

test('animated GIF and WebP require the last frame to decode as well as the first', async t => {
  const { request } = await fixture(t);
  const animated = {
    gif: 'R0lGODlhAgACAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAAgACAAAIBgABCAQQEAAh+QQBCgABACwAAAAAAgACAIEAAP8AAAAAAAAAAAAIBgABCAQQEAA7',
    webp: 'UklGRsQAAABXRUJQVlA4WAoAAAACAAAAAQAAAQAAQU5JTQYAAAAAAAAAAABBTk1GSgAAAAAAAAAAAAEAAAEAAGQAAAJWUDggMgAAADABAJ0BKgIAAgABQCYloAADcAD+8ut///mwP/bz/wR6Af//0uD//pcH//S4P/SkAAAAQU5NRkYAAAAAAAAAAAABAAABAABkAAAAVlA4IC4AAAA0AQCdASoCAAIAAAAmJaAAA3AA/vtV4///S4P/+lwf/9Lg/9Lg//rV5Vesq6AA',
  };
  let revision = 0;
  for (const [type, dataBase64] of Object.entries(animated)) {
    const created = await request('/avatar', 'POST', { revision, dataBase64 });
    assert.equal(created.status, 200, type);
    const saved = await created.json();
    revision = saved.revision;
    const damaged = Buffer.from(dataBase64, 'base64');
    if (type === 'gif') damaged[damaged.lastIndexOf(0x2c) + 22] = 14;
    else damaged.fill(0xff, damaged.lastIndexOf('VP8 ') + 18);
    const rejected = await request('/avatar', 'POST', { revision, dataBase64: damaged.toString('base64') });
    assert.equal(rejected.status, 400, type);
    assert.deepEqual(await (await request()).json(), saved);
  }
});
