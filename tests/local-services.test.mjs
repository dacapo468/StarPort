import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { stageMacosServices } from '../scripts/install-macos-services.mjs';
import { readLocalServices, localServicesEnvironment } from '../scripts/local-services.mjs';

test('a machine profile selects a shared HTTPS service without exposing a personal server', t => {
  const data = mkdtempSync(join(tmpdir(), 'starport-services-'));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  assert.equal(readLocalServices(data, data), null);
  const write = config => writeFileSync(join(data, 'local-services.json'), JSON.stringify(config));
  write({ collaborationUrl: 'https://groups.example.com/' });
  assert.deepEqual(localServicesEnvironment(readLocalServices(data, data), {}), { STARPORT_COLLAB_URL: 'https://groups.example.com' });
  write({ collaborationUrl: 'https://groups.example.com', server: true, events: 'poll' });
  const config = readLocalServices(data, data);
  assert.deepEqual(localServicesEnvironment(config, {}), {
    STARPORT_COLLAB_URL: 'https://groups.example.com', STARPORT_PUBLIC_URL: 'https://groups.example.com', STARPORT_COLLAB_EVENTS: 'poll'
  });
  assert.throws(() => localServicesEnvironment(config, { STARPORT_PUBLIC_URL: 'https://another.example' }), /冲突/);
  for (const collaborationUrl of ['http://192.168.1.1:3218', 'https://user:password@groups.example.com', 'https://groups.example.com/path', 'https://groups.example.com/?invite=private']) {
    write({ collaborationUrl });
    assert.throws(() => readLocalServices(data, data), /HTTPS/);
  }
  write({ collaborationUrl: 'https://groups.example.com', server: 'false' });
  assert.throws(() => readLocalServices(data, data), /布尔/);
  write({ collaborationUrl: 'https://groups.example.com', events: 'unknown' });
  assert.throws(() => readLocalServices(data, data), /events/);
});

test('staged macOS service entries load all dependencies and serve shared assets', async t => {
  const data = mkdtempSync(join(tmpdir(), 'starport-staged-services-'));
  const release = join(data, 'release');
  let account, group;
  t.after(async () => {
    await account?.close();
    await group?.close();
    rmSync(data, { recursive: true, force: true, maxRetries: 4 });
  });
  stageMacosServices(join(import.meta.dirname, '..'), release);
  const load = file => import(pathToFileURL(join(release, file)).href);
  const { createAccountHub } = await load('src/accounts/server.mjs');
  const { createCollaborationHub } = await load('src/collaboration/server.mjs');
  account = createAccountHub({ port: 0, dataDir: join(data, 'accounts') });
  group = createCollaborationHub({ port: 0, dataDir: join(data, 'groups') });
  await account.listen();
  await group.listen();
  const check = async (url, pattern) => {
    const reply = await fetch(url);
    assert.equal(reply.status, 200, url);
    assert.match(await reply.text(), pattern, url);
  };
  await check(account.origin(), /\/account\/custom-theme\.css/);
  await check(account.origin() + '/tokens.css', /--surface-base/);
  await check(account.origin() + '/primitives.css', /\.sp-btn/);
  await check(account.origin() + '/theme.js', /StarportTheme/);
  await check(account.origin() + '/theme-engine.js', /StarportThemeEngine/);
  await check(group.origin() + '/mobile/style.css', /:root/);
  await check(group.origin() + '/vendor/marked.min.js', /marked/);
  await check(group.origin() + '/vendor/purify.min.js', /DOMPurify/);
});

test('macOS service preflight rejects a source dependency missing from the staged copy', t => {
  const data = mkdtempSync(join(tmpdir(), 'starport-service-preflight-'));
  t.after(() => rmSync(data, { recursive: true, force: true, maxRetries: 4 }));
  const source = join(data, 'source');
  stageMacosServices(join(import.meta.dirname, '..'), source);
  writeFileSync(join(source, 'src/accounts/fixture-service-extra.mjs'), 'export const available = true;');
  appendFileSync(join(source, 'src/accounts/server.mjs'), "\nimport './fixture-service-extra.mjs';\n");
  assert.throws(() => stageMacosServices(source, join(data, 'next')), {
    stderr: /ERR_MODULE_NOT_FOUND.*fixture-service-extra\.mjs|fixture-service-extra\.mjs[\s\S]*ERR_MODULE_NOT_FOUND/
  });
});
