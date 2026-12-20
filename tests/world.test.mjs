import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createHub, ROOT } from '../src/server.mjs';
import { Store } from '../src/storage.mjs';
import { PROVIDER_IDS } from '../src/provider-ids.mjs';
import { DEFAULT_NEW_ROOM_COMPANIONS } from '../src/workflows.mjs';
import {
  resolveHostUsername,
  PLAYER_PRESET_IDS,
  inferWorldProvider,
  DEFAULT_COMPANION_SPECS,
  BUILTIN_COMPANION_SPECS,
  DEFAULT_RANDOM_CONFIG as BACKEND_DEFAULT_RANDOM,
  isFileEditActivityItem as backendIsFileEdit,
  presetLayout,
} from '../src/plugins/world.mjs';
import { CHAT_STATUS_ORDER, CHAT_STATUS_LABELS, resolveWorldChatStatus,
  isFileEditActivityItem, messageHasFileEdit, patchHasFileEdit, stableCompanionIdentity } from '../public/world/catalog.js';
import { resolvePersonality } from '../public/world/engine/bond-pack.js';

const selectedOptions = provider => ({ [provider]: { model: 'test-model',
  ...(provider === 'deepseek' ? { provider: 'deepseek-account' } : {}) } });

test('world entry, immersion and TeX navigation do not request page fullscreen or lock Escape', () => {
  for (const path of ['world-dock.js', 'world/main.js', 'latex/main.js']) {
    const source = readFileSync(new URL('../public/' + path, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /requestFullscreen|request-fullscreen|\.keyboard\??\.lock/, path);
  }
});

function makeMinimalGlbBuffer() {
  const jsonChunk = Buffer.from('{"asset":{"version":"2.0"}} ', 'utf8');
  const totalLen = 12 + 8 + jsonChunk.length;
  const buf = Buffer.alloc(totalLen);
  buf.write('glTF', 0, 4, 'ascii');
  buf.writeUInt32LE(2, 4);
  buf.writeUInt32LE(totalLen, 8);
  buf.writeUInt32LE(jsonChunk.length, 12);
  buf.writeUInt32LE(0x4e4f534a, 16); // JSON
  jsonChunk.copy(buf, 20);
  return buf;
}

test('world plugin serves realm state, saves layouts with host-pc invariant, and manages external VRM avatars', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-world-test-'));
  // Seed one local VRM file before boot
  const avatarsDir = join(dataDir, 'world', 'avatars');
  mkdirSync(avatarsDir, { recursive: true });
  writeFileSync(join(avatarsDir, 'claude_v3.vrm'), makeMinimalGlbBuffer());
  const hub = createHub({ port: 0, dataDir, registry: { list: async () => [] } });

  const port = await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${port}`;
  const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };

  const response = await fetch(base + '/world/');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-security-policy'), /img-src 'self' data: blob:/);
  assert.match(response.headers.get('content-security-policy'), /connect-src 'self' data: blob:/);
  const html = await response.text();
  assert.match(html, /id="world-canvas"/);
  assert.doesNotMatch(html, /__HUB_TOKEN__|fp-reticle|world-collab-deck/);

  // 2. Default world detects the local VRM with an empty roster
  const stateRes = await fetch(base + '/api/world/state?roomId=default', { headers });
  assert.equal(stateRes.status, 200);
  const worldState = await stateRes.json();
  const expectedHostUser = resolveHostUsername();
  assert.ok(expectedHostUser.length > 0);
  assert.equal(worldState.hostUser, expectedHostUser);
  assert.equal(worldState.playerAvatar, 'preset:nav-male');
  assert.equal(worldState.layout.spawn.rot, 0, 'spawns facing north into courtyard in first-person');
  assert.equal(worldState.avatars.length, 1);
  assert.equal(worldState.avatars[0].filename, 'claude_v3.vrm');
  const defaultHostPc = worldState.layout.items.find(it => it.kind === 'host-pc');
  assert.ok(defaultHostPc, 'includes host-pc exit terminal');
  assert.equal(defaultHostPc.label, expectedHostUser, 'names host-pc after current OS username');
  assert.deepEqual(worldState.layout.residents, []);

  // 3. Saving a layout without host-pc automatically re-injects host-pc with OS username so user cannot lock themselves out
  const putRes = await fetch(base + '/api/world/layout', {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      roomId: 'default',
      avatarBindings: { c_test: 'claude_v3.vrm' },
      layout: {
        realm: 'coastal-terrace',
        terrain: [{ id: 't_high', kind: 'terrace-platform', x: 2, z: -4, rot: 0, w: 6, d: 4, h: 0.8 }],
        items: [{ id: 'f_d1', kind: 'desk-scholar', x: 2, y: 0.8, z: -4, rot: 1.57, companionId: null }],
        residents: [],
      },
    }),
  });
  assert.equal(putRes.status, 200);
  const saved = await putRes.json();
  assert.equal(saved.layout.realm, 'coastal-terrace');
  const savedHostPc = saved.layout.items.find(it => it.kind === 'host-pc');
  assert.ok(savedHostPc, 'preserves host-pc invariant');
  assert.equal(savedHostPc.label, expectedHostUser, 'preserves OS username on re-injected host-pc');
  assert.equal(saved.avatarBindings.c_test, 'claude_v3.vrm');

  const avatar = await fetch(base + worldState.avatars[0].url, { headers });
  assert.equal(avatar.status, 200);
  assert.equal(avatar.headers.get('cache-control'), 'private, max-age=86400');
  const etag = avatar.headers.get('etag');
  assert.ok(etag);
  await avatar.arrayBuffer();
  const validated = await fetch(base + worldState.avatars[0].url, { headers: { ...headers, 'If-None-Match': etag } });
  assert.equal(validated.status, 304);
  assert.equal((await validated.arrayBuffer()).byteLength, 0);
  const unauthorized = await fetch(base + worldState.avatars[0].url, { headers: { 'If-None-Match': etag } });
  assert.equal(unauthorized.status, 401);

  // 4. Upload a new VRM via POST /api/world/avatar, stream it via GET, and block path traversal
  const uploadRes = await fetch(base + '/api/world/avatar', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      name: 'deepseek_chan.vrm',
      data: 'data:model/gltf-binary;base64,' + makeMinimalGlbBuffer().toString('base64'),
    }),
  });
  assert.equal(uploadRes.status, 201);
  const uploaded = await uploadRes.json();
  assert.equal(uploaded.avatars.length, 2);

  const streamRes = await fetch(base + '/api/world/avatar?name=deepseek_chan.vrm', { headers });
  assert.equal(streamRes.status, 200);
  assert.equal(streamRes.headers.get('content-type'), 'model/gltf-binary');
  assert.equal((await streamRes.arrayBuffer()).byteLength, makeMinimalGlbBuffer().length);

  const badTraversal = await fetch(base + '/api/world/avatar?name=..%2Fhub.sqlite', { headers });
  assert.equal(badTraversal.status, 400);

  // 5. Switch player avatar across all 8 protagonist presets, local VRM, and direct player VRM upload
  for (const presetId of PLAYER_PRESET_IDS) {
    const r = await fetch(base + '/api/world/player-avatar', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ playerAvatar: presetId }),
    });
    assert.equal(r.status, 200, presetId);
    assert.equal((await r.json()).playerAvatar, presetId);
  }
  const setVrmRes = await fetch(base + '/api/world/player-avatar', {
    method: 'PUT',
    headers,
    body: JSON.stringify({ playerAvatar: 'vrm:claude_v3.vrm' }),
  });
  assert.equal(setVrmRes.status, 200);
  assert.equal((await setVrmRes.json()).playerAvatar, 'vrm:claude_v3.vrm');

  const missingVrmRes = await fetch(base + '/api/world/player-avatar', {
    method: 'PUT',
    headers,
    body: JSON.stringify({ playerAvatar: 'vrm:nonexistent.vrm' }),
  });
  assert.equal(missingVrmRes.status, 404);

  const playerUploadRes = await fetch(base + '/api/world/avatar', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      name: 'custom_player.vrm',
      data: 'data:model/gltf-binary;base64,' + makeMinimalGlbBuffer().toString('base64'),
      asPlayer: true,
    }),
  });
  assert.equal(playerUploadRes.status, 201);
  const playerUploaded = await playerUploadRes.json();
  assert.equal(playerUploaded.playerAvatar, 'vrm:custom_player.vrm');
});

test('projects supply multiple working folders and history resolves renamed conversations by UUID', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-world-room-'));
  const dirA = mkdtempSync(join(tmpdir(), 'starport-room-dirA-'));
  const dirB = mkdtempSync(join(tmpdir(), 'starport-room-dirB-'));
  const seenRuns = [];

  const fakeRun = async ({ provider, cwd, roomDirs = [], contextTools, emit, prompt }) => {
    seenRuns.push({ provider, cwd, roomDirs, prompt });
    let extra = '';
    const target = /READ_CHAT ([\w-]+)/.exec(prompt)?.[1];
    if (target && contextTools) {
      const readRes = await contextTools.call('starport_history_read', { chatId: target });
      extra = ' | Read: ' + readRes.text.replace(/\s+/g, ' ').trim().slice(0, 120);
    }
    emit({ type: 'session', id: provider + '-sess' });
    emit({ type: 'replace', text: `[${provider} main] ok${extra}` });
  };

  const registry = {
    resolve: () => ({ command: process.execPath, prefixArgs: [] }),
    probe: async () => ({ loggedIn: true }),
    models: async () => ({ models: [] }),
    list: async () => [],
    record: () => {},
  };

  const hub = createHub({
    port: 0,
    dataDir,
    registry,
    implementations: { claude: fakeRun, deepseek: fakeRun, codex: fakeRun },
  });
  const port = await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(dirA, { recursive: true, force: true });
    rmSync(dirB, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${port}/api`;
  const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };

  const project = await (await fetch(`${base}/workbench/projects`, {
    method: 'POST', headers, body: JSON.stringify({ name: '科研', workspaces: [dirA, dirB] }),
  })).json();
  assert.deepEqual(project.workspaces, [dirA, dirB]);
  const create = (provider, title, workspaces) => fetch(`${base}/workbench/chats`, {
    method: 'POST', headers, body: JSON.stringify({ project_id: project.id, provider, title, options: selectedOptions(provider),
      ...(workspaces ? { follow_project: false, workspaces } : {}) }),
  }).then(r => r.json());
  const c1 = await create('claude', '哈密顿量推导');
  const c3 = await create('deepseek', '数值验证', [dirB]);
  assert.equal(c3.workspace, dirB);
  for (const c of [c1, c3]) assert.ok(!('roomNumber' in c));
  const wState = await (await fetch(`${base}/world/state?roomId=legacy`, { headers })).json();
  assert.ok(!('roomNumbers' in wState));
  const change = (chatId, title) => fetch(`${base}/chats/${chatId}`, { method: 'PATCH', headers, body: JSON.stringify({ title }) });
  assert.equal((await change(c1.id, '哈密顿量与能垒')).status, 200);
  const c2 = await create('codex', '哈密顿量推导', [dirB]);
  assert.ok(!('roomNumber' in c2));
  const appState = await (await fetch(`${base}/state?surface=workbench`, { headers })).json();
  assert.equal(appState.chats.find(x => x.id === c1.id).title, '哈密顿量与能垒');
  // Claude receives dirB as a co-working folder.
  await fetch(`${base}/chats/${c1.id}/messages`, { method: 'POST', headers, body: JSON.stringify({ text: '第一轮关键结论：能垒正比于 L' }) });
  while (hub.runner.active.has(c1.id)) await new Promise(r => setTimeout(r, 20));
  assert.equal(seenRuns[0].provider, 'claude');
  assert.ok(seenRuns[0].roomDirs.some(d => d.toLowerCase() === dirB.toLowerCase()), 'passes co-working roomDirs to adapter');

  assert.match(seenRuns[0].prompt, /#starport-chat=<chatId>/);
  assert.notEqual(c1.id,c2.id);
  const search = hub.store.search.search({ query: '哈密顿量推导', projectId: project.id });
  assert.equal(search.items[0].chat_id, c1.id);
  assert.equal(search.items[0].chatCreated, c1.created);
  assert.deepEqual(search.items[0].formerTitles, ['哈密顿量推导']);
  // Read the original conversation from a different work folder by UUID.

  await fetch(`${base}/chats/${c3.id}/messages`, { method: 'POST', headers, body: JSON.stringify({ text: `请帮我核对 READ_CHAT ${c1.id}` }) });
  while (hub.runner.active.has(c3.id)) await new Promise(r => setTimeout(r, 20));
  const snap3 = await (await fetch(`${base}/chats/${c3.id}`, { headers })).json();
  const lastReply3 = snap3.messages.at(-1);
  assert.equal(lastReply3.provider, 'deepseek', 'recorded as a DeepSeek reply');
  assert.match(lastReply3.content, /能垒正比于 L/, 'reads sibling chat across different project working folder');

  // Switch the first conversation's provider.
  await fetch(`${base}/chats/${c1.id}`, { method: 'PATCH', headers, body: JSON.stringify({ provider: 'deepseek', options: selectedOptions('deepseek').deepseek }) });
  await fetch(`${base}/chats/${c1.id}/messages`, { method: 'POST', headers, body: JSON.stringify({ text: '继续算有限温修正' }) });
  while (hub.runner.active.has(c1.id)) await new Promise(r => setTimeout(r, 20));
  const snap1 = await (await fetch(`${base}/chats/${c1.id}`, { headers })).json();
  assert.equal(snap1.messages.at(-1).provider, 'deepseek');

  const renumber = await fetch(`${base}/chats/${c3.id}/number`, { method: 'PATCH', headers, body: JSON.stringify({ number: 10 }) });
  assert.equal(renumber.status, 404);
});

test('world layout accepts all Starport provider vendors and infers newly added vendor CLIs', async t => {
  assert.equal(inferWorldProvider('Qwen', 'qwen_v1.vrm'), 'qwen');
  assert.equal(inferWorldProvider('Kimi', 'kimi_v1.vrm'), 'kimi');
  assert.equal(inferWorldProvider('Grok', 'grok_v1.vrm'), 'grok');
  assert.equal(inferWorldProvider('GLM', 'glm_v1.vrm'), 'zcode');
  assert.equal(inferWorldProvider('混元', 'hunyuan_v1.vrm'), 'codebuddy');
  assert.equal(inferWorldProvider('MiniMax', 'minimax_v2.vrm'), 'mcode');

  const dataDir = mkdtempSync(join(tmpdir(), 'starport-world-prov-'));
  const hub = createHub({ port: 0, dataDir, registry: { list: async () => [] } });
  const port = await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${port}`;
  const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };
  const residents = PROVIDER_IDS.map((pid, idx) => ({
    id: `r_${pid}`,
    kind: 'vrm',
    name: pid,
    provider: pid,
    vrm: '',
    mode: 'stroll',
    deskId: null,
    x: -6 + idx * 1.2,
    y: 0,
    z: 2,
    rot: 0,
  }));

  const putRes = await fetch(base + '/api/world/layout', {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      roomId: 'default',
      layout: { realm: 'floating-isle', terrain: [], items: [], residents },
    }),
  });
  assert.equal(putRes.status, 200);
  const saved = await putRes.json();
  assert.deepEqual(
    saved.layout.residents.map(r => r.provider),
    [...PROVIDER_IDS],
    'preserves every vendor provider without overwriting to deepseek'
  );
});

test('world mounted folders API supports Codex-style add, list, and delete for both rooms and default workbench', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-world-folders-'));
  const f1 = mkdtempSync(join(tmpdir(), 'starport-mf-1-'));
  const f2 = mkdtempSync(join(tmpdir(), 'starport-mf-2-'));
  const hub = createHub({ port: 0, dataDir, registry: { list: async () => [] } });
  const port = await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(f1, { recursive: true, force: true });
    rmSync(f2, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${port}`;
  const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };

  // 1. Default workbench: mount 2 folders, verify list, delete 1st folder, verify remaining
  const add1 = await (await fetch(`${base}/api/world/folders`, {
    method: 'POST', headers, body: JSON.stringify({ roomId: 'default', folder: f1 }),
  })).json();
  assert.equal(add1.folders.length, 1);

  const add2 = await (await fetch(`${base}/api/world/folders`, {
    method: 'POST', headers, body: JSON.stringify({ roomId: 'default', folder: f2 }),
  })).json();
  assert.equal(add2.folders.length, 2);

  const del1 = await (await fetch(`${base}/api/world/folders`, {
    method: 'DELETE', headers, body: JSON.stringify({ roomId: 'default', folder: f1 }),
  })).json();
  assert.equal(del1.folders.length, 1);
  assert.equal(del1.folders[0].toLowerCase(), f2.toLowerCase());

  // 2. Named room: syncs directly with /api/groups/:id/folders and /api/world/state
  const room = await (await fetch(`${base}/api/groups`, {
    method: 'POST', headers, body: JSON.stringify({ name: '多目录房间' }),
  })).json();
  await fetch(`${base}/api/world/folders`, {
    method: 'POST', headers, body: JSON.stringify({ roomId: room.id, folder: f1 }),
  });
  await fetch(`${base}/api/world/folders`, {
    method: 'POST', headers, body: JSON.stringify({ roomId: room.id, folder: f2 }),
  });
  const wState = await (await fetch(`${base}/api/world/state?roomId=${room.id}`, { headers })).json();
  assert.equal(wState.mountedFolders.length, 2);

  const afterRm = await (await fetch(`${base}/api/world/folders`, {
    method: 'DELETE', headers, body: JSON.stringify({ roomId: room.id, folder: f2 }),
  })).json();
  assert.equal(afterRm.folders.length, 1);


});

test('the nine-companion VRM pack seeds vendor defaults, then supports activation, edits, and deletion', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-world-companions-'));
  const avatarsDir = join(dataDir, 'world', 'avatars');
  mkdirSync(avatarsDir, { recursive: true });
  for (const fn of [
    'gpt_v2.vrm',
    'gemini_v2.vrm',
    'claude_v3.vrm',
    'deepseek_v7.vrm',
    'kimi_v1.vrm',
    'glm_v1.vrm',
    'qwen_v1.vrm',
    'grok_v1.vrm',
    'minimax_v2.vrm',
  ]) {
    writeFileSync(join(avatarsDir, fn), makeMinimalGlbBuffer());
  }

  const fakeRun = async ({ provider, emit }) => {
    emit({ type: 'session', id: provider + '-s1' });
    emit({ type: 'replace', text: `Hello from ${provider}` });
  };
  const registry = {
    resolve: () => ({ command: process.execPath, prefixArgs: [] }),
    probe: async () => ({ loggedIn: true }),
    models: async () => ({ models: [] }),
    list: async () => [],
    record: (id, ok) => {
      const all = hub.store.setting('verification', {});
      all[id] = { ok, date: new Date().toISOString() };
      hub.store.setSetting('verification', all);
    },
  };

  const hub = createHub({
    port: 0,
    dataDir,
    registry,
    implementations: { claude: fakeRun, kimi: fakeRun },
  });
  const port = await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${port}`;
  const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };

  // The main workbench exposes the companion roster in the bottom-left menu.
  const indexHtml = await (await fetch(base + '/')).text();
  assert.ok(indexHtml.includes('id="companion-templates-btn"'), 'includes bottom-left Companion Templates button');
  assert.equal(indexHtml.includes('id="companions-manager"'), false, 'old 伙伴管理 button is replaced');

  // Fresh installs seed the default profiles and leave the workbench empty before a first chat.
  const meta0 = await (await fetch(base + '/api/world/companions', { headers })).json();
  assert.equal(meta0.companions.length, DEFAULT_COMPANION_SPECS.length);
  assert.deepEqual(
    meta0.companions.map(c => [c.name, c.provider, c.model, c.avatarImage]),
    [
      ['ChatGPT', 'codex', '', 'chatgpt.png'],
      ['Gemini', 'antigravity', '', 'gemini.png'],
      ['Claude', 'claude', '', 'claude.png'],
      ['DeepSeek', 'deepseek', '', 'deepseek.png'],
      ['Kimi', 'kimi', '', 'kimi.png'],
      ['GLM', 'zcode', '', 'glm.png'],
      ['Qwen', 'qwen', '', 'qwen.png'],
      ['Grok', 'grok', '', 'grok.png'],
      ['MiniMax', 'mcode', '', 'minimax.png'],
      ['Hunyuan', 'codebuddy', '', 'hunyuan.png'],
    ]
  );
  const builtinFaceRes = await fetch(base + '/api/world/companion-avatar?name=chatgpt.png', { headers });
  assert.equal(builtinFaceRes.status, 200, 'serves built-in AI-girl facial avatar image out of the box');
  assert.equal(builtinFaceRes.headers.get('content-type'), 'image/png');
  assert.equal(meta0.avatarBindings.default_chatgpt, 'gpt_v2.vrm');
  assert.equal(meta0.avatarBindings.default_glm, 'glm_v1.vrm');
  assert.equal(meta0.avatarBindings.default_minimax, 'minimax_v2.vrm');
  assert.deepEqual(meta0.activatedProviders, []);
  assert.deepEqual(meta0.sceneResidents, []);

  // Before any vendor conversation, preset 3D layout places 0 locked AI-girl residents
  const wState0 = await (await fetch(base + '/api/world/state?roomId=default', { headers })).json();
  assert.equal(wState0.layout.residents.length, 0, 'unactivated AI-girls are not placed before first chat');

  // 2. Complete first chat with Claude and Kimi -> activates ONLY claude & kimi!
  for (const prov of ['claude', 'kimi']) {
    const chat = await (await fetch(base + (prov === 'claude' ? '/api/workbench/chats' : '/api/chats'), {
      method: 'POST', headers, body: JSON.stringify({ provider: prov, workspace: dataDir, options: selectedOptions(prov) }),
    })).json();
    await fetch(`${base}/api/chats/${chat.id}/messages`, {
      method: 'POST', headers, body: JSON.stringify({ text: '你好' }),
    });
    while (hub.runner.active.has(chat.id)) await new Promise(r => setTimeout(r, 20));
  }

  const wState1 = await (await fetch(base + '/api/world/state?roomId=default', { headers })).json();
  assert.deepEqual(new Set(wState1.activatedProviders), new Set(['claude', 'kimi']));
  assert.deepEqual(
    wState1.layout.residents.map(r => r.name),
    ['Claude', 'Kimi'],
    'only activated vendors unlock for 3D world placement'
  );

  // Persist layout, then edit Claude's name & VRM in Companion Manager and delete Kimi -> layout syncs cleanly
  await fetch(base + '/api/world/layout', {
    method: 'PUT',
    headers,
    body: JSON.stringify({ roomId: 'default', layout: wState1.layout }),
  });

  await fetch(base + '/api/companions/default_claude', {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ name: 'Claude 博士', provider: 'claude', model: 'claude-opus-4-6' }),
  });
  await fetch(base + '/api/world/companion-sync', {
    method: 'POST',
    headers,
    body: JSON.stringify({ companionId: 'default_claude', vrm: 'claude_v3.vrm' }),
  });

  await fetch(base + '/api/companions/default_kimi', { method: 'DELETE', headers });
  await fetch(base + '/api/world/companion-sync', {
    method: 'POST',
    headers,
    body: JSON.stringify({ companionId: 'default_kimi', deleted: true }),
  });

  const wState2 = await (await fetch(base + '/api/world/state?roomId=default', { headers })).json();
  assert.equal(wState2.layout.residents.length, 1);
  assert.equal(wState2.layout.residents[0].name, 'Claude 博士');
  assert.equal(wState2.layout.residents[0].model, 'claude-opus-4-6');

  // Deleted default companion does NOT resurrect automatically on normal GET, only when /seed is requested
  const metaAfterDel = await (await fetch(base + '/api/world/companions', { headers })).json();
  assert.equal(metaAfterDel.companions.length, DEFAULT_COMPANION_SPECS.length - 1);
  const reseeded = await (await fetch(base + '/api/world/companions/seed', { method: 'POST', headers, body: '{}' })).json();
  assert.equal(reseeded.companions.length, DEFAULT_COMPANION_SPECS.length);
});

test('file-read & file-write detection and live /api/world/state work snapshot', async t => {
  // 1. File-read AND file-write tool classifier across Claude, Codex, Antigravity, DeepSeek, ZCode & ACP providers
  for (const workItem of [
    { name: 'Read', status: 'running', input: { file_path: 'a.js' } },
    { name: 'default_api:read_file', status: 'running', input: { Path: 'a.js' } },
    { name: 'view_file', status: 'running' },
    { name: 'Grep', status: 'running' },
    { name: 'Glob', status: 'running' },
    { name: 'list_dir', status: 'running' },
    { name: 'fs/read_text_file', status: 'running' },
    { name: 'str_replace_editor', status: 'running', input: { command: 'view' } },
    { nativeType: 'commandExecution', status: 'running', input: 'Get-Content src/server.mjs' },
    { name: 'Edit', status: 'running', input: { file_path: 'a.js' } },
    { name: 'MultiEdit', status: 'running' },
    { name: 'Write', status: 'running', input: { file_path: 'b.py' } },
    { name: 'default_api:edit_file', status: 'running' },
    { name: 'write_file', status: 'complete' },
    { name: 'apply_patch', status: 'running' },
    { nativeType: 'fileChange', status: 'running' },
    { kind: 'diff', nativeType: 'turnDiff', text: '@@ -1 +1 @@\n+ok' },
    { name: 'Edit src/main.js', status: 'running' },
    { name: 'Read README.md', status: 'running' },
    { name: '读取文件 README.md', status: 'running' },
    { name: '编辑文件 README.md', status: 'running' },
    { name: 'fs/write_text_file', status: 'running' },
  ]) {
    assert.equal(isFileEditActivityItem(workItem), true, `detects file work: ${JSON.stringify(workItem)}`);
    assert.equal(backendIsFileEdit(workItem), true, `backend detects file work: ${JSON.stringify(workItem)}`);
  }

  // Non-file tools and denied tools MUST NOT trigger seat/laptop transition
  for (const nonWorkItem of [
    { name: 'Bash', status: 'running', input: { command: 'npm test' } },
    { nativeType: 'commandExecution', status: 'running', input: 'npm test' },
    { name: 'TodoWrite', status: 'running' },
    { name: 'update_steps', status: 'running' },
    { name: 'starport_memory_propose', status: 'running' },
    { name: 'search_web', status: 'running' },
    { name: 'Edit', status: 'denied' },
    { name: 'read_file', status: 'denied' },
    { kind: 'diff', text: '   ' },
  ]) {
    assert.equal(isFileEditActivityItem(nonWorkItem), false, `ignores non-file tool: ${JSON.stringify(nonWorkItem)}`);
    assert.equal(backendIsFileEdit(nonWorkItem), false);
  }

  assert.equal(messageHasFileEdit({ details: { tools: [{ id: 't0', name: 'update_steps' }] } }), false);
  assert.equal(messageHasFileEdit({ details: { tools: [{ id: 't1', name: 'Read', status: 'running' }] } }), true);
  assert.equal(messageHasFileEdit({ details: { tools: [{ id: 't2', name: 'edit_file', status: 'running' }] } }), true);
  assert.equal(patchHasFileEdit({ lists: { tools: { rows: [{ id: 't3', name: 'read_file', status: 'running' }] } } }), true);
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-world-liveedit-'));
  let allowFinish;
  const finishGate = new Promise(r => { allowFinish = r; });
  let enteredEditPhase;
  const editPhaseReady = new Promise(r => { enteredEditPhase = r; });

  const fakeEditRun = async ({ emit }) => {
    emit({ type: 'session', id: 'edit-sess-1' });
    emit({ type: 'tool', id: 'call_read', name: 'read_file', status: 'complete', input: { Path: 'README.md' } });
    await new Promise(r => setTimeout(r, 40));
    emit({ type: 'tool', id: 'call_edit', name: 'edit_file', status: 'running', input: { Path: 'README.md' } });
    // Wait >1s for runner's coalesced SQLite save or trigger urgent phase so /api/world/state sees persisted trace too
    emit({ type: 'phase', phase: 'answering' });
    enteredEditPhase();
    await finishGate;
    emit({ type: 'tool', id: 'call_edit', name: 'edit_file', status: 'complete' });
    emit({ type: 'replace', text: '已修改 README.md' });
  };

  const hub = createHub({
    port: 0,
    dataDir,
    registry: {
      resolve: () => ({ command: process.execPath, prefixArgs: [] }),
      probe: async () => ({ loggedIn: true }),
      models: async () => ({ models: [] }),
      list: async () => [],
      record: () => {},
    },
    implementations: { claude: fakeEditRun },
  });
  const port = await hub.listen();
  t.after(async () => {
    allowFinish();
    await hub.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${port}`;
  const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };
  const chat = await (await fetch(base + '/api/chats', {
    method: 'POST', headers, body: JSON.stringify({ provider: 'claude', options: selectedOptions('claude') }),
  })).json();
  await fetch(`${base}/api/chats/${chat.id}/messages`, {
    method: 'POST', headers, body: JSON.stringify({ text: '请修改 README.md' }),
  });

  await editPhaseReady;
  const wDuring = await (await fetch(base + '/api/world/state?roomId=default', { headers })).json();
  const activeEntry = wDuring.activeWork.find(w => w.chatId === chat.id);
  assert.ok(activeEntry, 'reports running turn in activeWork');
  assert.equal(activeEntry.editingFiles, true, 'marks editingFiles=true once edit_file tool starts');
  assert.equal(activeEntry.statusText, '正在思考', 'follows the text version status wording');

  allowFinish();
  while (hub.runner.active.has(chat.id)) await new Promise(r => setTimeout(r, 20));
  const wAfter = await (await fetch(base + '/api/world/state?roomId=default', { headers })).json();
  assert.equal(wAfter.activeWork.length, 0, 'clears activeWork once turn finishes');
});

test('saved companion activity configurations retain defaults and custom weights', async t => {
  // 5. Backend PUT /api/world/layout & GET /api/world/state persist mode='random', randomDefaults & per-companion randomConfig + HTML dialog
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-world-random-'));
  const hub = createHub({ port: 0, dataDir, registry: { list: async () => [] } });
  const port = await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${port}`;
  const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };

  const putRes = await fetch(base + '/api/world/layout', {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      roomId: 'default',
      layout: {
        realm: 'floating-isle',
        randomDefaults: {
          deskMinutes: 25, strollMinutes: 12, standMinutes: 6, pairCombMinutes: 9, pairLapMinutes: 15,
          deskWeight: 2, strollWeight: 1, standWeight: 1, pairCombWeight: 1, pairLapWeight: 1,
        },
        terrain: [],
        items: [],
        residents: [
          {
            id: 'r_claude',
            kind: 'vrm',
            name: 'Claude',
            provider: 'claude',
            vrm: '',
            mode: 'random',
            deskId: null,
            randomConfig: {
              deskMinutes: 40, strollMinutes: 15, standMinutes: 5, pairCombMinutes: 10, pairLapMinutes: 18,
              deskWeight: 40, strollWeight: 20, standWeight: 10, pairCombWeight: 15, pairLapWeight: 15,
            },
            x: 1.2,
            y: 0,
            z: 1.8,
            rot: 0,
          },
        ],
      },
    }),
  });
  assert.equal(putRes.status, 200);
  const saved = await putRes.json();
  assert.equal(saved.layout.randomDefaults.deskMinutes, 25);
  assert.equal(saved.layout.randomDefaults.pairCombMinutes, 9);
  assert.equal(saved.layout.randomDefaults.pairLapMinutes, 15);
  assert.equal(saved.layout.residents[0].mode, 'random');
  assert.deepEqual(saved.layout.residents[0].randomConfig, {
    deskMinutes: 40,
    strollMinutes: 15,
    standMinutes: 5,
    pairCombMinutes: 10,
    pairLapMinutes: 18,
    deskWeight: 40,
    strollWeight: 20,
    standWeight: 10,
    pairCombWeight: 15,
    pairLapWeight: 15,
  });
});

test('stored companion pair actions preserve participant identities and roles', async t => {

  const dataDir = mkdtempSync(join(tmpdir(), 'starport-world-bonds-'));
  const hub = createHub({ port: 0, dataDir, registry: { list: async () => [] } });
  const port = await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${port}`;
  const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };
  const putRes = await fetch(base + '/api/world/layout', {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      roomId: 'default',
      layout: {
        realm: 'floating-isle',
        terrain: [],
        items: [],
        residents: [
          {
            id: 'r_claude',
            kind: 'vrm',
            name: 'Claude',
            provider: 'claude',
            vrm: '',
            mode: 'pair-comb',
            pairPartnerId: 'r_deepseek',
            pairRole: 'giver',
            deskId: null,
            x: 0,
            y: 0,
            z: 2,
            rot: 0,
          },
          {
            id: 'r_deepseek',
            kind: 'vrm',
            name: 'DeepSeek',
            provider: 'deepseek',
            vrm: '',
            mode: 'pair-comb',
            pairPartnerId: 'r_claude',
            pairRole: 'receiver',
            deskId: null,
            x: 1,
            y: 0,
            z: 2,
            rot: 0,
          },
        ],
      },
    }),
  });
  assert.equal(putRes.status, 200);
  const saved = await putRes.json();
  const savedClaude = saved.layout.residents.find(r => r.id === 'r_claude');
  const savedDeepSeek = saved.layout.residents.find(r => r.id === 'r_deepseek');
  assert.equal(savedClaude.mode, 'pair-comb');
  assert.equal(savedClaude.pairPartnerId, 'r_deepseek');
  assert.equal(savedClaude.pairRole, 'giver');
  assert.equal(savedDeepSeek.mode, 'pair-comb');
  assert.equal(savedDeepSeek.pairPartnerId, 'r_claude');
  assert.equal(savedDeepSeek.pairRole, 'receiver');
});

test('single-scene layout, roster and global companion settings persist through service routes', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-world-room-sync-'));
  const avatarsDir = join(dataDir, 'world', 'avatars');
  mkdirSync(avatarsDir, { recursive: true });
  for (const fn of ['claude_v3.vrm', 'deepseek_v7.vrm', 'grok_v1.vrm', 'gpt_v2.vrm']) {
    writeFileSync(join(avatarsDir, fn), makeMinimalGlbBuffer());
  }

  const fakeRun = async ({ provider, emit }) => {
    emit({ type: 'session', id: provider + '-sess' });
    emit({ type: 'replace', text: `ok-${provider}` });
  };
  const hub = createHub({
    port: 0,
    dataDir,
    registry: {
      resolve: () => ({ command: process.execPath, prefixArgs: [] }),
      probe: async () => ({ loggedIn: true }),
      models: async id => ({
        models: id === 'claude' ? [{ id: 'claude-opus-4-6', label: 'Claude Opus 4.6' }] : [],
        effort: { defaultLevel: 'high', choices: [{ value: 'low', label: '低' }, { value: 'high', label: '高' }, { value: 'max', label: 'Max' }] },
        source: 'native',
      }),
      list: async () => [],
      record: (id, ok) => {
        const all = hub.store.setting('verification', {});
        all[id] = { ok, date: new Date().toISOString() };
        hub.store.setSetting('verification', all);
      },
    },
    implementations: { claude: fakeRun, deepseek: fakeRun, grok: fakeRun },
  });
  const port = await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${port}`;
  const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };

  // 1. Seed default companions & activate Claude, DeepSeek, and Grok via first chat
  await fetch(base + '/api/world/companions', { headers });
  for (const prov of ['claude', 'deepseek', 'grok']) {
    const chat = await (await fetch(base + '/api/chats', {
      method: 'POST', headers, body: JSON.stringify({ provider: prov, options: selectedOptions(prov) }),
    })).json();
    await fetch(`${base}/api/chats/${chat.id}/messages`, {
      method: 'POST', headers, body: JSON.stringify({ text: 'hi' }),
    });
    while (hub.runner.active.has(chat.id)) await new Promise(r => setTimeout(r, 20));
  }

  const initial = await (await fetch(`${base}/api/world/state`, { headers })).json();
  assert.deepEqual(initial.layout.residents.map(r => r.companionId),
    ['default_claude', 'default_deepseek', 'default_grok']);
  const layout = structuredClone(initial.layout);
  layout.realm = 'zen-courtyard';
  layout.residents[0] = { ...layout.residents[0], mode: 'random', deskId: null, x: 2.25, z: -1.75 };
  layout.residents = layout.residents.filter(r => r.companionId !== 'default_deepseek');
  const response = await fetch(base + '/api/world/layout', {
    method: 'PUT', headers, body: JSON.stringify({ layout }),
  });
  assert.equal(response.status, 200);
  for (const suffix of ['', '?roomId=legacy-a', '?roomId=legacy-b']) {
    const { layout } = await (await fetch(`${base}/api/world/state${suffix}`, { headers })).json();
    assert.equal(layout.realm, 'zen-courtyard');
    assert.deepEqual(layout.residents.map(r => r.companionId), ['default_claude', 'default_grok']);
    assert.deepEqual([layout.residents[0].mode, layout.residents[0].x, layout.residents[0].z], ['random', 2.25, -1.75]);
  }

  // 7. In-talk Companion Settings save (provider, model, effort='max', name) updates the single scene
  const patchCompRes = await fetch(base + '/api/companions/default_claude', {
    method: 'PATCH',
    headers,
    body: JSON.stringify({
      name: 'Opus',
      avatar: '🧡',
      provider: 'claude',
      model: 'claude-opus-4-6',
      effort: 'max',
      service: '',
    }),
  });
  assert.equal(patchCompRes.status, 200);
  await fetch(base + '/api/world/companion-sync', {
    method: 'POST',
    headers,
    body: JSON.stringify({ companionId: 'default_claude', vrm: 'claude_v3.vrm' }),
  });

  const defAfterCfg = await (await fetch(`${base}/api/world/state?roomId=default`, { headers })).json();
  assert.equal(defAfterCfg.layout.residents[0].name, 'Opus');
  assert.equal(defAfterCfg.layout.residents[0].model, 'claude-opus-4-6');
  assert.equal(defAfterCfg.layout.residents[0].effort, 'max');
});

test('provider connection, portrait uploads, placement and live work share the same companion', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-world-unified-'));
  const avatarsDir = join(dataDir, 'world', 'avatars');
  const portraitsDir = join(dataDir, 'world', 'portraits');
  mkdirSync(avatarsDir, { recursive: true });
  mkdirSync(portraitsDir, { recursive: true });

  const minPng = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
    'hex'
  );
  for (const fn of ['gpt_v2.vrm', 'gemini_v2.vrm', 'claude_v3.vrm', 'minimax_v2.vrm']) {
    writeFileSync(join(avatarsDir, fn), makeMinimalGlbBuffer());
  }
  for (const fn of ['chatgpt.png', 'gemini.png', 'claude.png', 'hunyuan.png', 'minimax.png']) {
    writeFileSync(join(portraitsDir, fn), minPng);
  }

  let unblockRun = null;
  const holdRun = async ({ provider, emit }) => {
    emit({ type: 'session', id: provider + '-live' });
    await new Promise(r => { unblockRun = r; });
    emit({ type: 'replace', text: 'done' });
  };
  const registry = {
    resolve: () => ({ command: process.execPath, prefixArgs: [] }),
    probe: async () => ({ loggedIn: true }),
    models: async () => ({ models: [] }),
    list: async () => [],
    record: () => {},
  };

  const hub = createHub({
    port: 0,
    dataDir,
    registry,
    implementations: Object.fromEntries(['antigravity', 'codex', 'claude', 'codebuddy', 'mcode'].map(provider =>
      [provider, async options => options.prompt.includes('Hold this turn') ? holdRun(options) : options.emit({ type: 'replace', text: 'Hi' })])),
  });
  const port = await hub.listen();
  t.after(async () => {
    unblockRun?.();
    await hub.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${port}`;
  const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };

  // 1. Main 2D page includes unified Companion sidebar list, right-middle packed settings button, lower portrait stage & embedded 3D VRM preview module
  const html = await (await fetch(base + '/')).text();
  assert.ok(html.includes('id="sidebar-companion-list"'), 'includes upper companion list');
  assert.ok(html.includes('id="companion-pack-btn"'), 'includes right-middle packed settings button');
  assert.ok(html.includes('id="companion-portrait-stage"'), 'includes lower 2D portrait stage');
  const previewModRes = await fetch(base + '/portrait-preview.js');
  assert.equal(previewModRes.status, 200, 'serves 2D portrait preview');
  assert.match(await previewModRes.text(), /export function openLargePortraitPreviewModal/);

  // Connection alone leaves the roster empty. Successful replies unlock and bind the art.
  const sync = async providers => (await fetch(base + '/api/world/companions/sync-connected', {
    method: 'POST', headers, body: JSON.stringify({ providers }),
  })).json();
  const connected = ['antigravity', 'codex', 'claude', 'codebuddy', 'mcode'];
  const initial = await sync(connected);
  assert.ok(initial.companions.every(companion => companion.gears.length === 0));
  hub.store.db.prepare("UPDATE companions SET data=json_set(data,'$.pendingDefaultGear',json('true')) WHERE id=?")
    .run('default_gemini');
  await fetch(base + '/api/state', { headers });
  await sync(connected);
  assert.deepEqual(hub.workflows.companion('default_gemini').gears, []);
  assert.deepEqual(initial.activatedProviders, []);
  assert.deepEqual(initial.sceneResidents, []);
  assert.deepEqual(initial.companions.map(c => c.builtinKey), DEFAULT_COMPANION_SPECS.map(spec => spec.id),
    'MiniMax contributes the fourth default VRM required to seed the pack');
  for (const provider of connected) {
    const chat = await (await fetch(base + '/api/chats', {
      method: 'POST', headers, body: JSON.stringify({ provider, options: selectedOptions(provider) }),
    })).json();
    const reply = await hub.runner.start(chat.id, 'Hello');
    await reply.done;
  }
  const synced = await sync(connected);
  assert.deepEqual(synced.activatedProviders, connected);
  assert.ok(synced.companions.every(c => c.role === ''));
  assert.ok(synced.companions.some(c => c.id === 'default_codebuddy' && c.provider === 'codebuddy'));
  assert.equal(synced.companionAvatars.find(avatar => avatar.filename === 'hunyuan.png')?.label, 'Hunyuan');
  const mini = synced.companions.find(c => c.builtinKey === 'default_minimax');
  assert.equal(mini?.provider, 'mcode');
  assert.equal(mini.name, 'MiniMax');
  assert.equal(mini.avatarImage, 'minimax.png');
  assert.equal(resolvePersonality(mini.bondPack, stableCompanionIdentity(mini)), 'energetic');
  assert.equal(synced.portraitBindings[mini.id], 'minimax.png');
  assert.equal(synced.avatarBindings[mini.id], 'minimax_v2.vrm');
  assert.ok(synced.sceneResidents.some(resident => resident.companionId === mini.id));
  assert.equal(synced.portraitBindings.default_gemini, 'gemini.png');
  assert.equal(synced.portraitBindings.default_codebuddy, 'hunyuan.png');
  assert.equal(synced.avatarBindings.default_gemini, 'gemini_v2.vrm');
  await fetch(base + '/api/world/avatar-binding', {
    method: 'PUT', headers, body: JSON.stringify({ companionId: mini.id, vrm: 'claude_v3.vrm' }),
  });
  assert.equal((await sync(['mcode'])).avatarBindings[mini.id], 'claude_v3.vrm');

  // 3. Portrait GET + custom portrait upload
  const getPt = await fetch(base + '/api/world/portrait?name=gemini.png', { headers });
  assert.equal(getPt.status, 200);
  assert.equal(getPt.headers.get('content-type'), 'image/png');

  const upPt = await (await fetch(base + '/api/world/portrait', {
    method: 'POST',
    headers: { ...headers, Origin: base },
    body: JSON.stringify({ name: 'custom_gemini.png', data: 'data:image/png;base64,' + minPng.toString('base64') }),
  })).json();
  assert.equal(upPt.portrait.filename, 'custom_gemini.png');
  assert.ok(upPt.portraits.some(p => p.filename === 'custom_gemini.png'));

  const hidden = await (await fetch(base + '/api/world/default-roster', {
    method: 'POST', headers, body: JSON.stringify({ companionId: 'default_claude', present: false }),
  })).json();
  assert.equal(hidden.sceneCompanionIds.includes('default_claude'), false);
  await fetch(base + '/api/world/companion-sync', {
    method: 'POST',
    headers: { ...headers, Origin: base },
    body: JSON.stringify({
      companionId: 'default_gemini',
      portrait: 'custom_gemini.png',
      mode: 'stroll',
    }),
  });
  const roomState2 = await (await fetch(`${base}/api/world/state`, { headers })).json();
  assert.equal(roomState2.portraitBindings.default_gemini, 'custom_gemini.png');
  assert.equal(roomState2.layout.residents.find(r => r.companionId === 'default_gemini').mode, 'stroll');

  // 5. Chat <-> Companion binding reports companionId in live activeWork snapshot
  hub.workflows.updateCompanion('default_gemini', { model: 'test-model' });
  const chat = await (await fetch(base + '/api/chats', {
    method: 'POST',
    headers,
    body: JSON.stringify({ provider: 'antigravity', companionId: 'default_gemini', options: selectedOptions('antigravity') }),
  })).json();
  await fetch(base + '/api/world/chat-companion', {
    method: 'POST',
    headers,
    body: JSON.stringify({ chatId: chat.id, companionId: 'default_gemini' }),
  });
  fetch(`${base}/api/chats/${chat.id}/messages`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ text: 'Hold this turn' }),
  }).catch(() => {});
  while (!unblockRun) await new Promise(r => setTimeout(r, 15));

  const liveWs = await (await fetch(`${base}/api/world/state`, { headers })).json();
  assert.ok(
    Array.isArray(liveWs.activeWork) && liveWs.activeWork.some(c => c.chatId === chat.id && c.companionId === 'default_gemini'),
    'bound 2D chat reports companionId to Little Planet live work snapshot'
  );
  unblockRun?.();
  while (hub.runner.active.has(chat.id)) await new Promise(r => setTimeout(r, 15));

  // 6. Global tuning reaches the scene while an existing conversation keeps its choice
  await fetch(`${base}/api/chats/${chat.id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ options: { mode: 'auto', permissionMode: 'allow-all', sandbox: true, model: 'gemini-custom-chat', effort: 'high' } }),
  });
  await fetch(`${base}/api/companions/default_gemini`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({
      provider: 'antigravity',
      model: 'gemini-4-neon-xhigh',
      effort: 'xhigh',
      service: '',
      options: {},
    }),
  });
  await fetch(`${base}/api/world/companion-sync`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ companionId: 'default_gemini' }),
  });
  const roomWsAfterCfg = await (await fetch(`${base}/api/world/state`, { headers })).json();
  const roomGemResident = roomWsAfterCfg.layout.residents.find(r => r.companionId === 'default_gemini');
  assert.equal(roomGemResident.model, 'gemini-4-neon-xhigh');
  assert.equal(roomGemResident.effort, 'xhigh');
  const existingChatSnap = await (await fetch(`${base}/api/chats/${chat.id}`, { headers })).json();
  assert.equal(existingChatSnap.chat.options.antigravity.model, 'gemini-custom-chat', 'existing chat keeps its own chosen model');
});

test('Little Planet defaults initialize chat folders and later edits stay independent', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-independent-folders-'));
  const dirA = mkdtempSync(join(tmpdir(), 'starport-dir-a-'));
  const dirB = mkdtempSync(join(tmpdir(), 'starport-dir-b-'));
  const dirC = mkdtempSync(join(tmpdir(), 'starport-dir-c-'));
  const dirD = mkdtempSync(join(tmpdir(), 'starport-dir-d-'));

  let capturedRun = null;
  const fakeCodex = async ({ cwd, roomDirs, prompt, initialContext, emit }) => {
    capturedRun = { cwd, roomDirs, prompt, initialContext };
    emit({ type: 'session', id: 'codex-indep-1' });
    emit({ type: 'replace', text: 'done' });
  };

  const hub = createHub({
    port: 0,
    dataDir,
    registry: {
      resolve: () => ({ command: process.execPath, prefixArgs: [] }),
      probe: async () => ({ loggedIn: true }),
      models: async () => ({ models: [] }),
      list: async () => [],
      record: () => {},
    },
    implementations: { codex: fakeCodex },
  });
  const port = await hub.listen();
  t.after(async () => {
    await hub.close();
    for (const d of [dataDir, dirA, dirB, dirC, dirD]) {
      rmSync(d, { recursive: true, force: true });
    }
  });

  const base = `http://127.0.0.1:${port}`;
  const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };
  const sameList = (actual, expected) =>
    assert.deepEqual(
      actual.map(p => p.toLowerCase()),
      expected.map(p => p.toLowerCase())
    );

  const planetFolder = async (method, change) => {
    const result = await fetch(`${base}/api/world/folders`, { method, headers, body: JSON.stringify(change) });
    assert.equal(result.status, 200, await result.clone().text());
    return result.json();
  };
  await planetFolder('POST', { folder: dirA });
  await planetFolder('POST', { folder: dirB });
  const promoted = await planetFolder('PATCH', { primary: dirB });
  sameList(promoted.folders, [dirB, dirA]);
  const chat1 = await (await fetch(`${base}/api/chats`, {
    method:'POST', headers, body:JSON.stringify({ provider:'codex', workspaces:promoted.folders, options:selectedOptions('codex') }),
  })).json();
  assert.equal(chat1.workspace.toLowerCase(), dirB.toLowerCase());
  sameList(chat1.workspaces, [dirB, dirA]);

  await planetFolder('POST', { folder: dirD });
  await planetFolder('PATCH', { primary: dirD });
  const {chat} = await (await fetch(`${base}/api/chats/${chat1.id}`, {headers})).json();
  sameList(chat.workspaces, [dirB, dirA]);

  // 4. Manage chat1's folders independently: add dirC, promote dirC to Primary, remove dirB -> Room defaults stay untouched!
  const addC = await (await fetch(`${base}/api/world/chat-folders`, {
    method: 'POST', headers, body: JSON.stringify({ chatId: chat1.id, folder: dirC }),
  })).json();
  sameList(addC.folders, [dirB, dirA, dirC]);

  const promoteC = await (await fetch(`${base}/api/world/chat-folders`, {
    method: 'PATCH', headers, body: JSON.stringify({ chatId: chat1.id, primary: dirC }),
  })).json();
  assert.equal(promoteC.workspace.toLowerCase(), dirC.toLowerCase());
  sameList(promoteC.folders, [dirC, dirB, dirA]);

  const rmB = await (await fetch(`${base}/api/world/chat-folders`, {
    method: 'DELETE', headers, body: JSON.stringify({ chatId: chat1.id, folder: dirB }),
  })).json();
  sameList(rmB.folders, [dirC, dirA]);

  const roomStill = await (await fetch(`${base}/api/world/folders`, { headers })).json();
  sameList(roomStill.folders, [dirD, dirB, dirA]);

  // 5. Runner passes chat1's Primary Folder as cwd, chat1's extra folder [dirA] as writable roomDirs, and clear non-forced prompt guidance
  await fetch(`${base}/api/chats/${chat1.id}/messages`, {
    method: 'POST', headers, body: JSON.stringify({ text: '检查工作目录权限' }),
  });
  while (hub.runner.active.has(chat1.id)) await new Promise(r => setTimeout(r, 15));

  assert.ok(capturedRun, 'runner invoked implementation');
  assert.equal(capturedRun.cwd.toLowerCase(), dirC.toLowerCase(), 'Primary Folder is passed as cwd');
  sameList(capturedRun.roomDirs, [dirA]);
  const promptText = String(capturedRun.prompt || '');
  assert.ok(promptText.includes('当前对话主工作文件夹（cwd，默认写入目录）'), 'prompt identifies the default working folder');
  assert.ok(promptText.toLowerCase().includes(dirA.toLowerCase()), 'prompt lists extra mounted folder');
  assert.ok(!promptText.toLowerCase().includes(dirD.toLowerCase()), 'prompt does not leak unmounted room default folder');

  // 6. Removing the sole remaining folder on a conversation is cleanly rejected
  const rmA = await (await fetch(`${base}/api/world/chat-folders`, {
    method: 'DELETE', headers, body: JSON.stringify({ chatId: chat1.id, folder: dirA }),
  })).json();
  sameList(rmA.folders, [dirC]);
  const rmLastRes = await fetch(`${base}/api/world/chat-folders`, {
    method: 'DELETE', headers, body: JSON.stringify({ chatId: chat1.id, folder: dirC }),
  });
  assert.equal(rmLastRes.status, 400);

  // 7. Main 2D page CSP permits blob/data textures and vrm-preview.js ships inline data-URL texture decoder + large 2D/3D viewers
  const mainRes = await fetch(`${base}/`);
  const csp = mainRes.headers.get('content-security-policy') || '';
  assert.match(csp, /img-src\s+'self'\s+data:\s+blob:/);
  assert.match(csp, /connect-src\s+'self'\s+blob:/);
  const vrmPreviewJs = await (await fetch(`${base}/portrait-preview.js`)).text();
  assert.ok(vrmPreviewJs.includes('openLargePortraitPreviewModal'), 'exports large 2D portrait lightbox');

});

test('the scene places only activated companions and persists manual ordering', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-default-room-companions-'));
  const avatarsDir = join(dataDir, 'world', 'avatars');
  mkdirSync(avatarsDir, { recursive: true });
  for (const fn of ['gpt_v2.vrm', 'gemini_v2.vrm', 'claude_v3.vrm', 'deepseek_v7.vrm', 'kimi_v1.vrm', 'glm_v1.vrm', 'qwen_v1.vrm', 'grok_v1.vrm']) {
    writeFileSync(join(avatarsDir, fn), makeMinimalGlbBuffer());
  }
  const hub = createHub({
    port: 0,
    dataDir,
    implementations: Object.fromEntries(PROVIDER_IDS.map(provider => [provider, async ({ emit }) => emit({ type: 'replace', text: 'Hi' })])),
    registry: {
      resolve: () => ({ command: process.execPath, prefixArgs: [] }),
      probe: async () => ({ loggedIn: true }),
      models: async () => ({ models: [] }),
      list: async () => [{ id: 'codebuddy', installed: true, loggedIn: true }],
      record: () => {},
    },
  });
  const port = await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${port}`;
  const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };
  for (const provider of ['codebuddy', 'codex', 'claude']) {
    const chat = hub.store.newChat({ provider, workspace: dataDir, options: selectedOptions(provider) });
    await (await hub.runner.start(chat.id, 'Hello')).done;
  }

  const expected = ['default_claude', 'default_chatgpt', 'default_codebuddy'];
  const { layout } = await (await fetch(`${base}/api/world/state`, { headers })).json();
  assert.deepEqual(new Set(layout.residents.map(r => r.companionId)), new Set(expected));
  const { sceneCompanionIds } = await (await fetch(`${base}/api/world/default-roster`, {
    method: 'POST', headers, body: JSON.stringify({ companionId: 'default_codebuddy', before: 'default_claude' }),
  })).json();
  assert.ok(sceneCompanionIds.indexOf('default_codebuddy') < sceneCompanionIds.indexOf('default_claude'));
  // Installing hunyuan_v1.vrm auto-binds default_codebuddy (Hunyuan) cleanly without overwriting custom picks
  writeFileSync(join(avatarsDir, 'hunyuan_v1.vrm'), makeMinimalGlbBuffer());
  const stateWithHunyuan = await (await fetch(`${base}/api/world/state`, { headers })).json();
  assert.equal(stateWithHunyuan.avatarBindings.default_codebuddy, 'hunyuan_v1.vrm');
  assert.equal(
    stateWithHunyuan.layout.residents.find(r => r.companionId === 'default_codebuddy')?.vrm,
    'hunyuan_v1.vrm'
  );
});

test('companion module supports uploadable image avatars, global default Little Planet behaviors, and singleton scene settings', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-companion-module-'));
  const hub = createHub({ port: 0, dataDir, registry: { list: async () => [] } });
  const port = await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${port}`;
  const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };

  // 1. Upload PNG avatar image via POST /api/world/companion-avatar and read back via GET
  const onePixelPngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const upRes = await fetch(base + '/api/world/companion-avatar', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      name: 'gemini_custom_avatar.png',
      data: 'data:image/png;base64,' + onePixelPngBase64,
    }),
  });
  assert.equal(upRes.status, 201);
  const upJson = await upRes.json();
  const uploadedAvatarFile = upJson.avatarImage.filename;
  assert.match(uploadedAvatarFile, /^gemini_custom_avatar_[a-z0-9]+\.png$/);
  assert.ok(upJson.companionAvatars.some(a => a.filename === uploadedAvatarFile), 'includes newly uploaded custom avatar alongside built-in AI-girl avatars');
  assert.equal(upJson.companionAvatars.length, BUILTIN_COMPANION_SPECS.length + 1);

  // Browser <img> requests authenticate via the HttpOnly SameSite=Strict hub cookie (or X-Hub-Token)
  const getImg = await fetch(base + '/api/world/companion-avatar?name=' + encodeURIComponent(uploadedAvatarFile), {
    headers: { Cookie: `hub=${hub.token}` },
  });
  assert.equal(getImg.status, 200);
  assert.equal(getImg.headers.get('content-type'), 'image/png');

  const badImg = await fetch(base + '/api/world/companion-avatar?name=..%2Fhub.sqlite', { headers });
  assert.equal(badImg.status, 400);

  // Seed default companions before patching default_gemini
  await fetch(base + '/api/world/companions/seed', { method: 'POST', headers, body: '{}' });

  await fetch(base + '/api/world/companions/sync-connected', {method:'POST', headers, body:JSON.stringify({providers:['antigravity']})});

  // 2. Save global companion module settings on default_gemini (avatarImage + default model + default Little Planet behavior)
  const patchGlobal = await fetch(base + '/api/companions/default_gemini', {
    method: 'PATCH',
    headers,
    body: JSON.stringify({
      name: 'Gemini',
      avatar: '✨',
      avatarImage: uploadedAvatarFile,
      provider: 'antigravity',
      model: 'gemini-3-pro',
      effort: 'medium',
    }),
  });
  assert.equal(patchGlobal.status, 200);
  assert.equal((await patchGlobal.json()).avatarImage, uploadedAvatarFile);

  const syncGlobal = await fetch(base + '/api/world/companion-sync', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      companionId: 'default_gemini',
      defaultBehavior: {
        mode: 'random',
        randomConfig: {
          deskMinutes: 10,
          strollMinutes: 5,
          standMinutes: 2,
          pairCombMinutes: 4,
          pairLapMinutes: 6,
          deskWeight: 50,
          strollWeight: 30,
          standWeight: 20,
          pairCombWeight: 0,
          pairLapWeight: 0,
        },
      },
    }),
  });
  assert.equal(syncGlobal.status, 200);
  const syncJson = await syncGlobal.json();
  assert.equal(syncJson.companionBehaviors.default_gemini.mode, 'random');

  const show = await fetch(base + '/api/world/default-roster', {
    method: 'POST', headers, body: JSON.stringify({ companionId: 'default_gemini', present: true }),
  });
  assert.equal(show.status, 200, await show.clone().text());
  for (const suffix of ['', '?roomId=legacy']) {
    const state = await (await fetch(`${base}/api/world/state${suffix}`, { headers })).json();
    const gemini = state.layout.residents.find(r => r.companionId === 'default_gemini');
    assert.deepEqual([gemini.model, gemini.effort, gemini.mode], ['gemini-3-pro', 'medium', 'random']);
    assert.equal(gemini.randomConfig.deskMinutes, 10);
    assert.equal(gemini.randomConfig.deskWeight, 50);
  }
});

test('individual templates round-trip media and legacy bundles convert to restricted companions and archived layouts', async t => {
  const dataDir1 = mkdtempSync(join(tmpdir(), 'starport-tpl-src-'));
  const dataDir2 = mkdtempSync(join(tmpdir(), 'starport-tpl-dst-'));
  const wsDir = mkdtempSync(join(tmpdir(), 'starport-tpl-ws-'));
  const hub1 = createHub({ port: 0, dataDir: dataDir1, registry: { list: async () => [] } });
  const hub2 = createHub({ port: 0, dataDir: dataDir2, registry: { list: async () => [] } });
  const port1 = await hub1.listen();
  const port2 = await hub2.listen();
  t.after(async () => {
    await hub1.close();
    await hub2.close();
    rmSync(dataDir1, { recursive: true, force: true });
    rmSync(dataDir2, { recursive: true, force: true });
    rmSync(wsDir, { recursive: true, force: true });
  });

  const base1 = `http://127.0.0.1:${port1}`;
  const h1 = { 'X-Hub-Token': hub1.token, 'Content-Type': 'application/json', Origin: base1 };
  const base2 = `http://127.0.0.1:${port2}`;
  const h2 = { 'X-Hub-Token': hub2.token, 'Content-Type': 'application/json', Origin: base2 };

  const onePixelPng =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  await fetch(base1 + '/api/world/companions/seed', { method: 'POST', headers: h1, body: '{}' });

  assert.equal((await fetch(base1 + '/api/templates/rooms', { headers: h1 })).status, 404);

  // 2. Upload custom avatarImage, custom portrait, and custom VRM on hub1, create a custom Companion Template, and 1-click export -> import on hub2!
  const avUp = await (await fetch(base1 + '/api/world/companion-avatar', {
    method: 'POST',
    headers: h1,
    body: JSON.stringify({ name: 'lyra_icon.png', data: 'data:image/png;base64,' + onePixelPng }),
  })).json();
  const ptUp = await (await fetch(base1 + '/api/world/portrait', {
    method: 'POST',
    headers: h1,
    body: JSON.stringify({ name: 'lyra_stand.png', data: 'data:image/png;base64,' + onePixelPng }),
  })).json();
  const vrmUp = await (await fetch(base1 + '/api/world/avatar', {
    method: 'POST',
    headers: h1,
    body: JSON.stringify({
      name: 'lyra_custom.vrm',
      data: 'data:model/gltf-binary;base64,' + makeMinimalGlbBuffer().toString('base64'),
    }),
  })).json();

  const createdLyra = await (await fetch(base1 + '/api/companions', {
    method: 'POST',
    headers: h1,
    body: JSON.stringify({
      name: '莉拉',
      avatar: '🌙',
      avatarImage: avUp.avatarImage.filename,
      persona: '沉静优雅的量子物理研究员',
      provider: 'claude',
      model: 'claude-opus-4-6',
      effort: 'xhigh',
      options: { permissionMode: 'auto' },
    }),
  })).json();
  await fetch(base1 + '/api/world/companion-sync', {
    method: 'POST',
    headers: h1,
    body: JSON.stringify({
      companionId: createdLyra.id,
      portrait: ptUp.portrait.filename,
      vrm: vrmUp.avatar.filename,
      defaultBehavior: { mode: 'random', randomConfig: { deskMinutes: 20, strollMinutes: 6, deskWeight: 70, strollWeight: 30 } },
      syncBehaviorToRooms: false,
    }),
  });

  const exportedCompPkg = await (
    await fetch(`${base1}/api/templates/companions/${createdLyra.id}/export`, { headers: h1 })
  ).json();
  assert.equal(exportedCompPkg.format, 'starport-companion-template');
  assert.ok(exportedCompPkg.assets.avatarImage?.dataBase64, 'embeds custom avatar image');
  assert.ok(exportedCompPkg.assets.portrait?.dataBase64, 'embeds custom 2D portrait');
  assert.ok(!Object.hasOwn(exportedCompPkg.template, 'vrm'));
  assert.ok(!Object.hasOwn(exportedCompPkg.assets, 'vrm'));
  const legacyCompPkg = { ...exportedCompPkg,
    template: { ...exportedCompPkg.template, vrm: vrmUp.avatar.filename },
    assets: { ...exportedCompPkg.assets, vrm: {
      filename: vrmUp.avatar.filename, dataBase64: makeMinimalGlbBuffer().toString('base64')
    } }
  };

  // Import Companion Template onto completely clean hub2!
  const impCompRes = await fetch(base2 + '/api/templates/companions/import', {
    method: 'POST',
    headers: h2,
    body: JSON.stringify(legacyCompPkg),
  });
  assert.equal(impCompRes.status, 201);
  const impCompJson = await impCompRes.json();
  assert.equal(impCompJson.imported.length, 1);
  const importedLyra = impCompJson.imported[0];
  assert.equal(importedLyra.name, '莉拉');
  assert.equal(importedLyra.model, 'claude-opus-4-6');
  assert.equal(importedLyra.effort, 'xhigh');
  assert.equal(importedLyra.behavior.mode, 'random');
  assert.equal(importedLyra.behavior.randomConfig.deskMinutes, 20);
  // Verify hub2 serves the imported custom portrait & VRM from disk!
  assert.equal(
    (await fetch(`${base2}/api/world/portrait?name=${encodeURIComponent(importedLyra.portrait)}`, { headers: h2 })).status,
    200
  );
  assert.equal(
    (await fetch(`${base2}/api/world/avatar?name=${encodeURIComponent(importedLyra.vrm)}`, { headers: h2 })).status,
    200
  );

  const archived = {format:'starport-room-template',version:1,template:{
    name:'科研特装',calls:{main:['slot_a']},
    members:[{slotId:'slot_a',config:{name:'Gemini·科研特装',provider:'antigravity',
      model:'neon',effort:'xhigh',access:'full',persona:'严谨推导',
      portrait:ptUp.portrait.filename,vrm:vrmUp.avatar.filename,behavior:{mode:'stroll'}}}],
    layout:{realm:'floating-isle',items:[],residents:[
      {id:'comp:slot_a',kind:'companion',name:'Gemini·科研特装',provider:'antigravity',mode:'stroll',x:2,z:-3},
    ]},
  },assets:{
    portraits:{[ptUp.portrait.filename]:exportedCompPkg.assets.portrait},
    vrms:{[vrmUp.avatar.filename]:legacyCompPkg.assets.vrm},
  }};
  const response = await fetch(base2 + '/api/templates/companions/import',{
    method:'POST',headers:h2,body:JSON.stringify(archived),
  });
  assert.equal(response.status,201,await response.clone().text());
  const {bundles:[converted]} = await response.json();
  const [gemini] = converted.companions;
  assert.equal(converted.name,'科研特装');
  assert.deepEqual([gemini.name,gemini.model,gemini.effort,gemini.behavior.mode],
    ['Gemini·科研特装','neon','xhigh','stroll']);
  const stored = hub2.workflows.companion(gemini.id);
  assert.equal(stored.access,'readonly');
  assert.deepEqual(stored.callTargets,[]);
  assert.equal((await fetch(base2+'/api/world/portrait?name='+encodeURIComponent(gemini.portrait),{headers:h2})).status,200);
  assert.equal((await fetch(base2+'/api/world/avatar?name='+encodeURIComponent(gemini.vrm),{headers:h2})).status,200);
  const {layouts:[record]} = await (await fetch(base2+'/api/templates/layouts',{headers:h2})).json();
  assert.equal(record.id,converted.layoutId);
  assert.deepEqual(record.layout.residents.map(r=>[r.companionId,r.x,r.z]),[[gemini.id,2,-3]]);
  const {layout} = await (await fetch(base2+'/api/world/state',{headers:h2})).json();
  assert.equal(layout.residents.some(r=>r.companionId===gemini.id),false);
});

test('custom GLB props survive legacy import and archive backup round trips', async t => {
  // 2. Spin up two hubs to test hero GLB serving, custom .glb upload/streaming/layout, and Room Template bundling
  const dir1 = mkdtempSync(join(tmpdir(), 'starport-props-hub1-'));
  const dir2 = mkdtempSync(join(tmpdir(), 'starport-props-hub2-'));
  const hub1 = createHub({ port: 0, dataDir: dir1, registry: { list: async () => [] } });
  const hub2 = createHub({ port: 0, dataDir: dir2, registry: { list: async () => [] } });
  const p1 = await hub1.listen();
  const p2 = await hub2.listen();
  t.after(async () => {
    await hub1.close();
    await hub2.close();
    rmSync(dir1, { recursive: true, force: true });
    rmSync(dir2, { recursive: true, force: true });
  });

  const base1 = `http://127.0.0.1:${p1}`;
  const base2 = `http://127.0.0.1:${p2}`;
  const h1 = { 'X-Hub-Token': hub1.token, 'Content-Type': 'application/json' };
  const h2 = { 'X-Hub-Token': hub2.token, 'Content-Type': 'application/json' };


  // Upload a custom .glb prop via POST /api/world/prop
  const glbBuf = makeMinimalGlbBuffer();
  const upRes = await fetch(base1 + '/api/world/prop', {
    method: 'POST',
    headers: h1,
    body: JSON.stringify({
      name: 'celadon_incense.glb',
      data: 'data:model/gltf-binary;base64,' + glbBuf.toString('base64'),
    }),
  });
  assert.equal(upRes.status, 201);
  const upData = await upRes.json();
  assert.equal(upData.prop.filename, 'celadon_incense.glb');
  assert.equal(upData.customProps.length, 1);

  // Stream custom .glb & block path traversal
  const getPropRes = await fetch(base1 + '/api/world/prop?name=celadon_incense.glb', { headers: h1 });
  assert.equal(getPropRes.status, 200);
  assert.equal(getPropRes.headers.get('content-type'), 'model/gltf-binary');
  assert.equal((await getPropRes.arrayBuffer()).byteLength, glbBuf.length);
  const badPropRes = await fetch(base1 + '/api/world/prop?name=..%2Fhub.sqlite', { headers: h1 });
  assert.equal(badPropRes.status, 400);

  // Save a scene layout with both solid and walkable custom props.
  const saveLayRes = await fetch(base1 + '/api/world/layout', {
    method: 'PUT',
    headers: h1,
    body: JSON.stringify({
      layout: {
        realm: 'zen-courtyard',
        terrain: [],
        items: [
          {
            id: 'f_custom_statue',
            kind: 'custom-glb',
            glb: 'celadon_incense.glb',
            scale: 1.8,
            elev: 0,
            walkable: false,
            label: '青瓷香炉',
            x: 2.0,
            y: 0,
            z: 1.5,
            rot: 0.78,
          },
          {
            id: 'f_custom_rug',
            kind: 'custom-glb',
            glb: 'celadon_incense.glb',
            scale: 2.0,
            elev: 0,
            walkable: true,
            label: '可穿过地垫',
            x: -2.0,
            y: 0,
            z: 1.5,
            rot: 0,
          },
        ],
        residents: [],
      },
    }),
  });
  assert.equal(saveLayRes.status, 200);
  const savedLay = (await saveLayRes.json()).layout;
  const statue = savedLay.items.find(i => i.id === 'f_custom_statue');
  const walkMat = savedLay.items.find(i => i.id === 'f_custom_rug');
  assert.equal(statue.glb, 'celadon_incense.glb');
  assert.equal(statue.scale, 1.8);
  assert.equal(statue.walkable, false);
  assert.equal(walkMat.walkable, true);


  const legacy = {format:'starport-room-template',version:1,template:{
    name:'香炉庭院',members:[],layout:savedLay,
  },assets:{props:{'celadon_incense.glb':{filename:'celadon_incense.glb',dataBase64:glbBuf.toString('base64')}}}};
  const imported = await fetch(base1+'/api/templates/companions/import',{
    method:'POST',headers:h1,body:JSON.stringify(legacy),
  });
  assert.equal(imported.status,201,await imported.clone().text());
  const {bundles:[bundle]} = await imported.json();
  const backup = await (await fetch(base1+'/api/export',{headers:h1})).json();
  const archive = backup.planetLayoutArchive;
  assert.equal(archive.imported[0].id,bundle.layoutId);
  assert.equal(archive.imported[0].layout.items.find(item=>item.id==='f_custom_statue').glb,'celadon_incense.glb');
  assert.equal(Object.hasOwn(archive,'assets'),false);
  const {media:[entry]}=await (await fetch(base1+'/api/templates/layouts',{headers:h1})).json();
  const mediaResponse=await fetch(base1+entry.download,{headers:h1});
  assert.match(mediaResponse.headers.get('Content-Disposition'),/^attachment;/);
  const mediaBackup=await mediaResponse.json();
  assert.deepEqual(mediaBackup.asset,{kind:'props',name:'celadon_incense.glb',dataBase64:glbBuf.toString('base64')});
  for (let attempt=0;attempt<2;attempt++) {
    const response = await fetch(base2+'/api/import',{method:'POST',headers:h2,body:JSON.stringify(backup)});
    assert.equal(response.status,200,await response.clone().text());
    const mediaRestore=await fetch(base2+'/api/import',{method:'POST',headers:h2,body:JSON.stringify(mediaBackup)});
    assert.equal(mediaRestore.status,200,await mediaRestore.clone().text());
  }
  const restored = await (await fetch(base2+'/api/export',{headers:h2})).json();
  assert.deepEqual(restored.planetLayoutArchive,archive);
  const restoredMedia=await (await fetch(base2+'/api/templates/layouts',{headers:h2})).json();
  assert.equal(restoredMedia.media.length,1);
  assert.deepEqual(await (await fetch(base2+restoredMedia.media[0].download,{headers:h2})).json(),mediaBackup);
  const {layout,customProps} = await (await fetch(base2+'/api/world/state',{headers:h2})).json();
  assert.equal(layout.items.some(item=>item.kind==='custom-glb'),false);
  assert.equal(customProps.length,0);

  // Delete custom .glb prop on hub1
  const delRes = await fetch(base1 + '/api/world/prop', {
    method: 'DELETE',
    headers: h1,
    body: JSON.stringify({ name: 'celadon_incense.glb' }),
  });
  assert.equal(delRes.status, 200);
  assert.equal((await delRes.json()).customProps.length, 0);
});

test('keybinding settings remain available in the main page and small planet', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-scenery-jump-'));
  const hub = createHub({ port: 0, dataDir, registry: { list: async () => [] } });
  const port = await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };

  const worldHtml = await (await fetch(`${base}/world/index.html`)).text();
  assert.ok(worldHtml.includes('id="esc-keybinds-grid"'), '2D ESC menu exposes keybinding grid');
  assert.ok(worldHtml.includes('id="reset-keybinds-btn"'), '2D ESC menu exposes reset keybinds button');
  const mainHtml = await (await fetch(`${base}/`)).text();
  assert.ok(mainHtml.includes('id="settings-tab-world"'), '2D settings dialog exposes 小星球 tab');
  assert.ok(mainHtml.includes('id="settings-world-keybinds"'), '2D settings dialog exposes keybinding grid');

});

test('music system plugin, cozy built-in original track, local chunked song storage, custom playlists, play modes, and 3D speaker binding', async t => {
  const { existsSync, readFileSync } = await import('node:fs');
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-music-test-'));
  const registry = {
    resolve: () => ({ command: process.execPath, prefixArgs: [] }),
    probe: async () => ({ loggedIn: true }),
    models: async () => ({ models: [] }),
    list: async () => [],
    record: () => {},
  };

  const hub = createHub({ port: 0, dataDir, registry, implementations: {} });
  const port = await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${port}`;
  const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };

  // Both the workbench and the living room load the music player and expose an entry point.
  const [htmlHome, html2d] = await Promise.all([
    (await fetch(base + '/')).text(),
    (await fetch(base + '/world/')).text(),
  ]);
  assert.ok(htmlHome.includes('/music-player.js') && htmlHome.includes('data-open-music-player'), 'home page loads music player');
  assert.ok(html2d.includes('/music-player.js') && html2d.includes('id="music-btn"'), '2D world loads music player');

  // 2. The three bundled tracks play in order on first world entry.
  const { MusicPlayerService, BUILTIN_TRACKS } = await import('../src/plugins/music.mjs');
  assert.equal(BUILTIN_TRACKS.length, 3, 'defines all 3 default StarPort tracks');

  const initState = await (await fetch(base + '/api/music/state', { headers })).json();
  assert.equal(initState.tracks.length, 3, 'seeds all 3 default StarPort tracks');
  assert.equal(initState.playerState.playMode, 'sequence');
  assert.equal(initState.playerState.autoPlayInWorld, true, 'defaults to auto-play on first virtual world open after cold start');
  assert.ok(typeof initState.bootSessionId === 'string' && initState.bootSessionId.length >= 8, 'exposes server cold-start bootSessionId');
  assert.equal(initState.bootWorldAutoPlayed, false, 'bootWorldAutoPlayed starts false on cold start');

  const defaultPl = initState.playlists.find(p => p.id === 'pl_cozy_default');
  assert.ok(defaultPl, 'default playlist exists');
  assert.equal(defaultPl.name, '星港默认歌单');
  assert.equal(initState.playerState.autoPlayPlaylistId, defaultPl.id);
  assert.equal(initState.playerState.activePlaylistId, defaultPl.id);
  assert.equal(initState.library.allPlaylistId, '__all__');
  assert.deepEqual(
    defaultPl.trackIds,
    ['track_sunlit_starport_home', 'track_luminous_starport_haven', 'track_luminous_sanctuary_bgm'],
    'default playlist contains all 3 default tracks'
  );

  const builtin = initState.tracks.find(tr => tr.id === 'track_sunlit_starport_home');
  assert.ok(builtin && builtin.builtin === true, 'Sunlit Starport Home metadata exists');
  assert.equal(builtin.title, 'Sunlit Starport Home');
  assert.equal(builtin.mime, 'audio/mp4');
  assert.ok(builtin.durationSec > 150 && builtin.durationSec < 160, 'duration is ~154.6s');
  for (const expectedId of ['track_sunlit_starport_home', 'track_luminous_starport_haven', 'track_luminous_sanctuary_bgm']) {
    const tr = initState.tracks.find(t => t.id === expectedId);
    assert.ok(tr && tr.builtin === true, `seeded ${expectedId}`);
    const diskPath = join(dataDir, 'music', 'tracks', tr.filename);
    assert.equal(existsSync(diskPath), true, `${tr.filename} stored under .data/music/tracks/`);
    const head = readFileSync(diskPath).subarray(0, 16);
    assert.equal(head.subarray(4, 8).toString('ascii'), 'ftyp', `${tr.filename} is a valid MP4/M4A audio container`);
  }
  const m4aBuf = readFileSync(join(dataDir, 'music', 'tracks', builtin.filename));

  // Verify cold-start first-open auto-play claim & persistent 2-option autoPlayInWorld setting
  const claimedState = await (await fetch(base + '/api/music/state', {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ claimBootAutoPlay: true, autoPlayInWorld: false }),
  })).json();
  assert.equal(claimedState.bootWorldAutoPlayed, true, 'marks bootWorldAutoPlayed true after first world entry');
  assert.equal(claimedState.playerState.autoPlayInWorld, false, 'persists Option 2 (never auto-play)');

  // Simulating a fresh StarPort cold start resets bootWorldAutoPlayed to false with a new bootSessionId while preserving autoPlayInWorld setting
  const coldRestartSvc = new MusicPlayerService(hub.store, { rootDir: join(dataDir, 'music') });
  const coldPayload = coldRestartSvc.publicPayload();
  assert.notEqual(coldPayload.bootSessionId, initState.bootSessionId, 'new cold start gets fresh bootSessionId');
  assert.equal(coldPayload.bootWorldAutoPlayed, false, 'new cold start resets bootWorldAutoPlayed to false');
  assert.equal(coldPayload.playerState.autoPlayInWorld, false, 'preserves user autoPlayInWorld choice across cold restarts');
  coldRestartSvc.updatePlayerAndSpeaker({ autoPlayInWorld: true });

  // The v1 migration replaces the old soundtrack while preserving playback settings.
  const migDir = mkdtempSync(join(tmpdir(), 'starport-music-mig-'));
  try {
    const fakeStore = {
      _v: {
        tracks: [{ id: 'track_warm_breeze', title: '星港暖风 · 尘歌小筑', filename: 'builtin_starport_warm_breeze.wav', builtin: true }],
        playlists: [{ id: 'pl_cozy_default', name: '尘歌暖居 · 默认歌单', trackIds: ['track_warm_breeze'] }],
        playerState: { playMode: 'sequence', activePlaylistId: 'pl_cozy_default', currentTrackId: 'track_warm_breeze', autoPlayInWorld: true },
        speakerBindings: { f_speaker: { playlistId: 'pl_cozy_default', playMode: 'sequence', volume: 0.72, spatialAudio: true } },
      },
      setting(_, d) { return this._v ?? d; },
      setSetting(_, v) { this._v = v; },
    };
    const migSvc = new MusicPlayerService(fakeStore, { rootDir: migDir });
    const migPayload = migSvc.publicPayload();
    assert.equal(migPayload.tracks.some(t => t.id === 'track_warm_breeze'), false, 'removes legacy synthesized v1 track');
    assert.equal(migPayload.tracks.length, 3, 'migrates to 3 default StarPort tracks');
    assert.equal(migPayload.playlists[0].name, '星港默认歌单');
    assert.equal(migPayload.playerState.autoPlayPlaylistId, defaultPl.id);
    assert.equal(migPayload.playerState.playMode, 'sequence');
    assert.equal(migPayload.speakerBindings.f_speaker.playMode, 'sequence');
  } finally {
    rmSync(migDir, { recursive: true, force: true });
  }

  // Stream endpoint supports both 200 full stream and 206 Partial Content byte-range requests
  const fullStream = await fetch(`${base}${builtin.url}`, { headers: { 'X-Hub-Token': hub.token } });
  assert.equal(fullStream.status, 200);
  assert.equal((await fullStream.arrayBuffer()).byteLength, m4aBuf.length);

  const rangeStream = await fetch(`${base}${builtin.url}&range=0-1023`, {
    headers: { 'X-Hub-Token': hub.token },
  });
  assert.equal(rangeStream.status, 206, 'supports HTTP 206 Partial Content byte slicing');
  assert.equal((await rangeStream.arrayBuffer()).byteLength, 1024);

  // 3. Upload local songs (both single-shot and multi-chunk upload) & persist locally
  const fakeWavA = m4aBuf.subarray(0, 8192);
  const upA = await (await fetch(base + '/api/music/tracks', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      filename: '晨光木吉他.wav',
      title: '晨光木吉他',
      artist: '旅人',
      durationSec: 128,
      dataBase64: fakeWavA.toString('base64'),
    }),
  })).json();
  assert.equal(upA.uploadedTrack.title, '晨光木吉他');
  assert.equal(existsSync(join(dataDir, 'music', 'tracks', upA.uploadedTrack.filename)), true);

  // Multi-chunk upload (2 chunks)
  const fakeMp3B = Buffer.concat([Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00'), Buffer.alloc(5000, 0x55)]);
  const uploadId = 'up_chunk_test_01';
  await fetch(base + '/api/music/upload-chunk', {
    method: 'POST',
    headers,
    body: JSON.stringify({ uploadId, index: 0, dataBase64: fakeMp3B.subarray(0, 2500).toString('base64') }),
  });
  await fetch(base + '/api/music/upload-chunk', {
    method: 'POST',
    headers,
    body: JSON.stringify({ uploadId, index: 1, dataBase64: fakeMp3B.subarray(2500).toString('base64') }),
  });
  const upB = await (await fetch(base + '/api/music/upload-complete', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      uploadId,
      filename: '星夜钢琴曲.mp3',
      title: '星夜钢琴曲',
      artist: '星港乐师',
      durationSec: 215,
    }),
  })).json();
  assert.equal(upB.uploadedTrack.title, '星夜钢琴曲');
  const streamedB = Buffer.from(await (await fetch(`${base}${upB.uploadedTrack.url}`, { headers: { 'X-Hub-Token': hub.token } })).arrayBuffer());
  assert.equal(streamedB.length, fakeMp3B.length, 'chunked upload reassembles exact local audio bytes');

  // 4. Create named playlists, rename them, and place different songs into different playlists
  const pl1Res = await (await fetch(base + '/api/music/playlists', {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: '深夜编程歌单', trackIds: [builtin.id, upB.uploadedTrack.id] }),
  })).json();
  const pl2Res = await (await fetch(base + '/api/music/playlists', {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: '午后红茶歌单', trackIds: [upA.uploadedTrack.id] }),
  })).json();
  const pl1Id = pl1Res.createdPlaylist.id;
  const pl2Id = pl2Res.createdPlaylist.id;
  assert.deepEqual(pl1Res.createdPlaylist.trackIds, [builtin.id, upB.uploadedTrack.id]);
  assert.deepEqual(pl2Res.createdPlaylist.trackIds, [upA.uploadedTrack.id]);

  // Rename pl1 and add builtin track to pl2
  const pl1Renamed = await (await fetch(base + '/api/music/playlists', {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ id: pl1Id, name: '星港夜读慢歌' }),
  })).json();
  assert.equal(pl1Renamed.playlists.find(p => p.id === pl1Id)?.name, '星港夜读慢歌');

  const pl2Updated = await (await fetch(base + '/api/music/playlists', {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ id: pl2Id, addTrackId: builtin.id }),
  })).json();
  assert.deepEqual(pl2Updated.playlists.find(p => p.id === pl2Id)?.trackIds, [upA.uploadedTrack.id, builtin.id]);

  // 5. Play modes (sequence, shuffle, single) & 3D speaker binding persistence
  for (const mode of ['shuffle', 'single', 'sequence']) {
    const st = await (await fetch(base + '/api/music/state', {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        playMode: mode,
        activePlaylistId: pl1Id,
        currentTrackId: upB.uploadedTrack.id,
        speakerId: 'f_speaker',
        speakerPlaylistId: pl1Id,
        speakerPlayMode: mode,
      }),
    })).json();
    assert.equal(st.playerState.playMode, mode, `persists play mode: ${mode}`);
    assert.equal(st.speakerBindings.f_speaker.playlistId, pl1Id, 'binds playlist to 3D speaker');
    assert.equal(st.speakerBindings.f_speaker.playMode, mode, 'binds playMode to 3D speaker');
  }

  // Delete playlist preserves local songs (3 built-in default tracks + 2 uploaded tracks = 5)
  const afterDelPl = await (await fetch(base + '/api/music/playlists', {
    method: 'DELETE',
    headers,
    body: JSON.stringify({ id: pl2Id }),
  })).json();
  assert.equal(afterDelPl.playlists.some(p => p.id === pl2Id), false);
  assert.equal(afterDelPl.tracks.length, 5, 'deleting a playlist preserves local songs');

  const musicPatch = (path, method, patch) => fetch(base + '/api/music/' + path, {
    method, headers, body: JSON.stringify(patch),
  });
  const renamedDefault = await (await musicPatch('playlists', 'PATCH', { id: defaultPl.id, name: '早间音乐' })).json();
  assert.equal(renamedDefault.playlists.find(p => p.id === defaultPl.id)?.name, '早间音乐');
  assert.equal(renamedDefault.playerState.autoPlayPlaylistId, defaultPl.id);
  const blocked = await musicPatch('playlists', 'DELETE', { id: defaultPl.id });
  assert.equal(blocked.status, 400);
  assert.match((await blocked.json()).error, /请先切换自动播放歌单/);
  const repinned = await (await musicPatch('state', 'PATCH', { autoPlayPlaylistId: pl1Id })).json();
  assert.equal(repinned.playerState.autoPlayPlaylistId, pl1Id);
  const deleted = await musicPatch('playlists', 'DELETE', { id: defaultPl.id });
  assert.equal(deleted.status, 200);
  assert.equal((await deleted.json()).playlists.some(p => p.id === defaultPl.id), false);

  // 6. 3D Speaker prop ('music-speaker') catalog, presetLayout, legacy room auto-seed, animated parts & climbable solid
  const worldState = await (await fetch(base + '/api/world/state?roomId=default', { headers })).json();
  const speakerItem = worldState.layout.items.find(it => it.kind === 'music-speaker');
  assert.ok(speakerItem, 'preset Little Planet layout places music-speaker beside lounge sofa');

  // Legacy room saved before music-speaker existed gets f_speaker auto-seeded once without overwriting layout
  hub.store.setSetting('world.layouts.v1', {
    legacy_room: {
      version: 1,
      realm: 'floating-isle',
      spawn: { x: 0, z: 6, rot: 0 },
      terrain: [],
      items: [{ id: 'f_sofa', kind: 'lounge-sofa', x: 1.8, y: 0, z: 6.2, rot: -2.9, label: '' }],
      residents: [],
    },
  });
  const legacyLoaded = await (await fetch(base + '/api/world/state?roomId=legacy_room', { headers })).json();
  assert.ok(legacyLoaded.layout.items.some(it => it.kind === 'music-speaker'), 'auto-seeds speaker into legacy saved room');


});

test('queue steer, edit and delete support screenshot attachments and tool traces', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-world-talk-test-'));
  let steeredPayloads = [];
  let releaseTurn;
  const turnGate = new Promise(r => { releaseTurn = r; });

  const registry = {
    resolve: id => ({ id, command: process.execPath, prefixArgs: [] }),
    probe: async () => ({ loggedIn: true }),
    models: async () => ({ models: [] }),
    list: async id => [{ id, name: id, installed: true, loggedIn: true }],
    record: () => {},
  };

  const claudeImpl = async ({ emit, setControl }) => {
    setControl?.({
      inputMode: 'steer',
      canSend: () => true,
      steer: async text => {
        steeredPayloads.push(text);
        return { delivery: 'accepted' };
      },
      stop: async () => { releaseTurn(); },
    });
    emit?.({ type: 'session', id: 'sess_world_1' });
    emit?.({ type: 'activity', item: { id: 'th1', kind: 'thinking', status: 'running', text: '分析需求结构…' } });
    emit?.({ type: 'activity', item: { id: 'cmd1', kind: 'tool', nativeType: 'commandExecution', name: 'Bash', status: 'complete', input: { command: 'git status' }, output: 'clean' } });
    await turnGate;
    emit?.({ type: 'activity', item: { id: 'th1', kind: 'thinking', status: 'complete', text: '分析需求结构…' } });
    emit?.({ type: 'replace', text: '全部检查完成。' });
    emit?.({ type: 'final-answer', text: '全部检查完成。' });
  };

  const hub = createHub({
    port: 0,
    dataDir,
    registry,
    implementations: { claude: claudeImpl },
  });
  const port = await hub.listen();
  t.after(async () => {
    releaseTurn();
    await hub.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${port}`;
  const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };


  // 2. Upload screenshot attachment (same payload as Ctrl+V paste) & send initial message + queued message + edit + steer + delete
  const png1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQYV2P4z8DwHwAFgwJ/l79AwgAAAABJRU5ErkJggg==';
  const att = await (await fetch(`${base}/api/attachments`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: 'screenshot-test.png', data: png1x1 }),
  })).json();
  assert.ok(att.id && att.mime === 'image/png', 'screenshot upload succeeds');

  const chat = await (await fetch(`${base}/api/chats`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ provider: 'claude', workspace: process.cwd(), options: selectedOptions('claude') }),
  })).json();

  await fetch(`${base}/api/chats/${chat.id}/messages`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ text: '第一条任务', attachments: [att.id] }),
  });

  const live1 = await (await fetch(`${base}/api/live?chatId=${chat.id}`, { headers })).json();
  assert.equal(live1.run?.inputMode, 'steer', 'running claude task exposes steer inputMode');
  assert.equal(live1.run?.inputReady, true, 'running claude task is ready for steer');

  // Enqueue 2 waiting messages while busy
  const q1 = await (await fetch(`${base}/api/chats/${chat.id}/queue`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ text: '排队补充指示一', runId: live1.run.id, clientId: 'c1', attachments: [att.id] }),
  })).json();
  const q2 = await (await fetch(`${base}/api/chats/${chat.id}/queue`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ text: '排队待删消息二', runId: live1.run.id, clientId: 'c2' }),
  })).json();
  assert.equal(q2.queue.length, 2, 'enqueues 2 items while companion is busy');

  // Begin-edit & save edit on item 1
  const item1 = q2.queue[0];
  const editBegun = await (await fetch(`${base}/api/chats/${chat.id}/queue/${item1.id}/edit`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ revision: item1.revision }),
  })).json();
  const revAfterBegin = editBegun.queue.find(x => x.id === item1.id).revision;
  const edited = await (await fetch(`${base}/api/chats/${chat.id}/queue/${item1.id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ revision: revAfterBegin, text: '已编辑的引导指示' }),
  })).json();
  const item1Edited = edited.queue.find(x => x.id === item1.id);
  assert.equal(item1Edited.content, '已编辑的引导指示');

  // Steer item 1 into running Claude task
  const steered = await (await fetch(`${base}/api/chats/${chat.id}/queue/${item1.id}/steer`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ revision: item1Edited.revision, runId: live1.run.id }),
  })).json();
  assert.equal(steered.queue.length, 1, 'steered item leaves queue');
  assert.ok(steeredPayloads.some(s => s.includes('已编辑的引导指示')), 'claude steer received edited guidance');

  // Delete item 2 from queue
  const item2 = steered.queue[0];
  const afterDel = await (await fetch(`${base}/api/chats/${chat.id}/queue/${item2.id}`, {
    method: 'DELETE',
    headers,
    body: JSON.stringify({ revision: item2.revision }),
  })).json();
  assert.equal(afterDel.queue.length, 0, 'queue empty after delete');

  releaseTurn();
});

test('floor-standing LaTeX smart display (`立地式电子屏` / collab-tex-screen): 3D prop mesh, 2-person station slots, auto-seeding, 4-way slide deck & TeX co-reading UI', async t => {
  // 3. One-time auto-seeding into pre-existing saved room layout & HTML markers for single/dual modes + 4-way chevrons + quotes
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-world-texscreen-'));
  const hub = createHub({
    port: 0,
    dataDir,
    registry: {
      resolve: id => ({ id, command: process.execPath, prefixArgs: [] }),
      probe: async () => ({ loggedIn: true }),
      models: async () => ({ models: [] }),
      list: async () => [],
      record: () => {},
    },
  });
  const port = await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${port}`;
  const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };

  // Save a legacy layout without texScreenSeeded -> GET /api/world/state seeds `f_tex_screen` once!
  await fetch(`${base}/api/world/layout`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      roomId: 'default',
      layout: {
        realm: 'floating-isle',
        speakerSeeded: true,
        terrain: [],
        items: [{ id: 'f_host_pc', kind: 'host-pc', x: -5, y: 0, z: 5, rot: 0, label: 'PC' }],
        residents: [],
      },
    }),
  });
  const stateAfterSeed = await (await fetch(`${base}/api/world/state?roomId=default`, { headers })).json();
  assert.ok(stateAfterSeed.layout.items.some(it => it.kind === 'collab-tex-screen'), 'auto-seeds 立地式电子屏 into pre-existing room layout');


  const latexHtml = await (await fetch(`${base}/latex/`)).text();
  assert.ok(latexHtml.includes('id="dock-editor-btn"'), 'the independent editor has the shared docking control');
  assert.ok(!latexHtml.includes('id="world-focus-talk-btn"'));
});

test('Little Planet conversations preserve priority and desk rollup across the four chat statuses', async t => {
  assert.deepEqual(CHAT_STATUS_ORDER, ['awaiting-approval', 'asking', 'running', 'unread']);
  assert.deepEqual(CHAT_STATUS_LABELS, {
    'awaiting-approval': '等待批准',
    asking: '等你回答问题',
    running: '正在执行任务',
    unread: '回答完成，待查看',
  });

  // 1. Per-chat status priority (`awaiting-approval > asking > running > unread`) + hidden `[工位]` desk rollup
  const ctx = {
    active: ['c_run', 'c_ask', 'c_app', 'desk_app_1', 'desk_sched_1'],
    asking: ['c_ask', 'c_app'],
    awaitingApproval: ['c_app', 'desk_app_1'],
    wfRunning: [{ id: 'wf_1', chatId: 'c_wf' }],
    deskChats: [
      { deskChatId: 'desk_app_1', parentChatId: 'c_parent_app', companionId: 'comp:claude' },
    ],
  };

  assert.deepEqual(resolveWorldChatStatus({ id: 'c_app', unread: true }, ctx), {
    status: 'awaiting-approval',
    label: '等待批准',
  });
  assert.deepEqual(resolveWorldChatStatus({ id: 'c_parent_app', unread: false }, ctx), {
    status: 'awaiting-approval',
    label: '等待批准',
  });
  assert.deepEqual(resolveWorldChatStatus({ id: 'c_ask', unread: true }, ctx), {
    status: 'asking',
    label: '等你回答问题',
  });
  assert.deepEqual(resolveWorldChatStatus({ id: 'c_run', unread: true }, ctx), {
    status: 'running',
    label: '正在执行任务',
  });
  assert.deepEqual(resolveWorldChatStatus({ id: 'c_wf', unread: false }, ctx), {
    status: 'running',
    label: '正在执行任务',
  });
  assert.deepEqual(resolveWorldChatStatus({ id: 'c_done', unread: true }, ctx), {
    status: 'unread',
    label: '回答完成，待查看',
  });
  assert.deepEqual(resolveWorldChatStatus({ id: 'c_idle', unread: false }, ctx), {
    status: '',
    label: '',
  });

  // 3. `/world/` serves shared `/chat-status.css`, `/approvals.js`, `/questions.js`, and interactive approval/question containers
  const dataDir = mkdtempSync(join(tmpdir(), 'starport-world-status4-'));
  const hub = createHub({
    port: 0,
    dataDir,
    registry: {
      resolve: id => ({ id, command: process.execPath, prefixArgs: [] }),
      probe: async () => ({ loggedIn: true }),
      models: async () => ({ models: [] }),
      list: async () => [],
      record: () => {},
    },
  });
  const port = await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const worldHtml = await (await fetch(`http://127.0.0.1:${port}/world/`)).text();
  assert.ok(worldHtml.includes('/chat-status.css'), 'loads shared 2D /chat-status.css');
  assert.doesNotMatch(worldHtml, /id="interact-(?:status|list|group)"/);
  assert.match(worldHtml, /id="host-attention-overlay"/);
});

const activationAssets = ['gpt_v2.vrm', 'gemini_v2.vrm', 'claude_v3.vrm', 'deepseek_v7.vrm',
  'kimi_v1.vrm', 'glm_v1.vrm', 'qwen_v1.vrm', 'grok_v1.vrm'];

async function activationFixture(t, dataDir, implementation) {
  const hub = createHub({
    dataDir, port: 0,
    registry: { resolve: () => ({ command: process.execPath }), probe: async () => ({ loggedIn: true }),
      list: async () => [], record() {} },
    implementations: Object.fromEntries(PROVIDER_IDS.map(provider => [provider, implementation])),
  });
  t.after(async () => { await hub.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + await hub.listen();
  const headers = { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' };
  const call = async (path, method = 'GET', body) => {
    const response = await fetch(base + '/api/' + path, { headers, method, body: JSON.stringify(body) });
    assert.ok(response.ok, await response.clone().text());
    return response.json();
  };
  const chat = (provider, group_id = null) => hub.store.newChat({ provider, workspace: dataDir, group_id, options: selectedOptions(provider) });
  const send = async (provider, text = 'hello', metadata = {}, groupId) =>
    (await hub.runner.start(chat(provider, groupId).id, text, [], metadata)).done;
  const state = (id = 'default') => call('world/state?roomId=' + id);
  const roster = async id => (await state(id)).layout.residents.map(row => row.companionId);
  return { hub, base, call, chat, send, state, roster };
}

test('zero, one, two, three or eight VRMs and connected CLIs never populate a fresh Little Planet', async t => {
  for (const count of [0, 1, 2, 3, 8]) await t.test(String(count), async t => {
    const dir = mkdtempSync(join(tmpdir(), 'starport-empty-activation-'));
    const assets = join(dir, 'world', 'avatars');
    mkdirSync(assets, { recursive: true });
    const names = count === 8 ? activationAssets : ['claude_v3.vrm', 'deepseek_v7.vrm', 'gpt_v2.vrm'];
    for (const name of names.slice(0, count)) writeFileSync(join(assets, name), makeMinimalGlbBuffer());
    const { hub, call, roster } = await activationFixture(t, dir);
    hub.store.setSetting('verification', { codex: { ok: true }, deepseek: { ok: true } });
    const connected = await call('world/companions/sync-connected', 'POST', { providers: PROVIDER_IDS });
    assert.deepEqual(connected.activatedProviders, []);
    assert.deepEqual(connected.sceneResidents, []);
    await call('world/companions/seed', 'POST', {});
    assert.deepEqual(await roster(), []);
    assert.deepEqual(await roster('old-link'), []);
  });
});

test('only successful human turns welcome companions, including final-answer-only and all supported built-ins without VRMs', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'starport-activation-'));
  let arrived;
  const { hub, call, chat, send, state, roster } = await activationFixture(t, dir, async ({ emit, prompt, signal }) => {
    if (prompt.includes('fail-turn')) {
      emit({ type: 'replace', text: 'partial' });
      throw Error('failed turn');
    }
    if (prompt.includes('abort-turn')) {
      await new Promise(resolve => {
        signal.addEventListener('abort', resolve, { once: true });
        arrived();
      });
      emit({ type: 'replace', text: 'partial' });
      return;
    }
    if (prompt.includes('blank-turn')) emit({ type: 'replace', text: ' \n\t ' });
    else emit({ type: 'final-answer', text: 'Success' });
  });
  const imported = chat('grok');
  hub.store.db.prepare('INSERT INTO history_imports VALUES(?,?,?,?)').run('grok', 'import-1', imported.id, imported.created);
  hub.store.message(imported.id, 'assistant', 'grok', 'from history');
  const verified = [];
  hub.runner.registry.record = (id, ok) => { if (ok) verified.push(id); };
  await send('claude', 'fail-turn');
  await send('codex', 'blank-turn');
  assert.deepEqual(verified, [], 'failed and empty replies must not verify a connection');
  const aborting = chat('deepseek');
  const entered = new Promise(resolve => { arrived = resolve; });
  const reply = await hub.runner.start(aborting.id, 'abort-turn');
  await Promise.race([entered, reply.done.then(() => assert.fail('Abort fixture did not start'))]);
  await hub.runner.stop(aborting.id);
  await reply.done;
  const desk = hub.workflows.newDesk(chat('kimi'), { provider: 'kimi', title: 'Maintenance', options: { model: 'test-model' }, meta: { compaction: true } });
  await (await hub.runner.start(desk.id, 'summarize', [], { desk: true, background: true, bare: true })).done;
  await send('qwen', 'system job', { systemTurn: true });
  await send('zcode', 'background job', { background: true });
  assert.deepEqual((await state()).activatedProviders, []);
  assert.deepEqual(await roster(), []);

  const expected = [];
  const specs = [...BUILTIN_COMPANION_SPECS].sort((a, b) => Number(b.provider === 'claude') - Number(a.provider === 'claude'));
  const factoryOrder = DEFAULT_NEW_ROOM_COMPANIONS.map(spec => spec.id);
  assert.deepEqual([...factoryOrder].sort(), BUILTIN_COMPANION_SPECS.map(spec => spec.id).sort());
  assert.ok(factoryOrder.includes('default_codebuddy') && factoryOrder.length === 10 && !factoryOrder.includes('default_ollama'));
  for (const { provider, id, avatarImage } of specs) {
    await send(provider, 'hello');
    assert.equal(verified.at(-1), provider);
    expected.push(id);
    assert.deepEqual(await roster(), expected);
    assert.equal(hub.workflows.companion(id).avatarImage, avatarImage);
    if (provider === 'claude') await call('world/layout', 'PUT', { roomId: 'default', layout: (await state()).layout });
  }
  assert.deepEqual(await roster('old-link'), expected);

  await call('world/default-roster', 'POST', { companionId: 'default_claude', inRoom: false });
  await call('companions/default_minimax', 'DELETE');
  await send('claude');
  await send('mcode');
  await send('codex');
  await call('world/companions/sync-connected', 'POST', { providers: ['claude', 'mcode'] });
  assert.deepEqual(await roster(), expected.filter(id => !['default_claude', 'default_minimax'].includes(id)));
  assert.equal(hub.workflows.companion('default_minimax'), null);
});

test('an existing default pack adds only Hunyuan and respects prior deletion', async t => {
  const id = 'default_codebuddy';
  for (const deleted of [false, true]) await t.test(deleted ? 'deleted' : 'missing', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'starport-hunyuan-upgrade-'));
    const old = new Store(join(dir, 'hub.sqlite'));
    old.setSetting('world.defaultCompanionsSeeded', true);
    if (deleted) old.setSetting('world.deletedDefaultCompanions', [id]);
    old.close();
    const { hub, call, send, roster } = await activationFixture(t, dir, async ({ emit }) => {
      emit({ type: 'replace', text: 'Hello from Hunyuan' });
    });
    const expected = deleted ? [] : [id];
    await hub.plugins.queue;
    assert.deepEqual(hub.workflows.workbenchOrder(), expected);
    assert.deepEqual((await call('world/companions')).companions.map(c => c.id), expected);
    assert.deepEqual(await roster(), []);
    if (deleted) return;
    const companion = hub.workflows.companion(id);
    assert.equal(companion.name, 'Hunyuan');
    assert.deepEqual(companion.gears, []);
    await send('codebuddy');
    assert.deepEqual(await roster(), [id]);
    assert.deepEqual(hub.workflows.companion(id).gears, []);
  });
});

test('MiniMax is restored by default seeding and appears after activation', async t => {
  const id = 'default_minimax';
  assert.equal(DEFAULT_COMPANION_SPECS.find(spec => spec.id === id)?.provider, 'mcode');
  assert.deepEqual(DEFAULT_NEW_ROOM_COMPANIONS.find(spec => spec.id === id), { id, memoryRead: true, memoryPropose: true });

  const dir = mkdtempSync(join(tmpdir(), 'starport-minimax-default-'));
  const { hub, call, send, roster } = await activationFixture(t, dir, async ({ emit }) => {
    emit({ type: 'replace', text: 'Hello from MiniMax' });
  });
  const seed = () => call('world/companions/seed', 'POST', {});
  assert.ok((await seed()).companions.some(c => c.id === id));

  await call(`companions/${id}`, 'DELETE');
  assert.ok(!(await call('world/companions')).companions.some(c => c.builtinKey === id));
  const restored = (await seed()).companions.find(c => c.builtinKey === id);
  assert.equal(restored?.provider, 'mcode');
  assert.notEqual(restored.id, id, 'restored companions have a new identity');

  assert.deepEqual(await roster(), []);
  await send('mcode');
  assert.deepEqual(await roster(), [restored.id]);

  await call('world/companion-sync', 'POST', { companionId: restored.id, deleted: true });
  assert.deepEqual(hub.store.setting('world.deletedDefaultCompanions'), [id]);
  assert.deepEqual(await roster(), []);
});

test('the first-entry hint is unset on an existing database and marking it shown is idempotent', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'starport-first-entry-'));
  const key = 'world.firstEntryActivationHintShown';
  const oldStore = new Store(join(dir, 'hub.sqlite'));
  oldStore.setSetting('world.layouts', { default: presetLayout() });
  oldStore.close();
  const { hub, call, state } = await activationFixture(t, dir);
  assert.equal((await state()).firstEntryActivationHintShown, false);
  assert.equal(hub.store.setting(key), null);
  assert.deepEqual(await call('world/first-entry-hint', 'POST'), { firstEntryActivationHintShown: true });
  assert.deepEqual(await call('world/first-entry-hint', 'POST'), { firstEntryActivationHintShown: true });
  assert.equal((await state()).firstEntryActivationHintShown, true);
  assert.equal(hub.store.setting(key), true);
});

test('bound and @ replies activate the exact companion across vendors and respect explicit put-away', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'starport-bound-activation-'));
  const { hub, call, chat, send, roster } = await activationFixture(t, dir, async ({ emit }) => {
    emit({ type: 'replace', text: 'Success' });
  });
  await call('world/companions/seed', 'POST', {});
  const one = await call('companions', 'POST', { name: 'One', provider: 'claude', gearVersion: 2, gears: [
    { id: 'native', name: 'Native', provider: 'claude', model: 'test-model' },
    { id: 'second', name: 'Second', provider: 'codex', model: 'test-model' },
  ] });
  const two = await call('companions', 'POST', { name: 'Two', provider: 'claude', model: 'test-model' });
  const bound = chat('codex');
  await call('world/chat-companion', 'POST', { chatId: bound.id, companionId: one.id });
  await (await hub.runner.start(bound.id, 'hello', [], {companionId:one.id,gearId:'second'})).done;
  assert.deepEqual(await roster(), [one.id]);
  await call('world/default-roster', 'POST', { companionId: one.id, inRoom: false });
  await send('claude', 'hello', { companionId: one.id });
  assert.deepEqual(await roster(), []);
  const parent = chat('claude');
  await hub.workflows.dispatch(parent.id, { text: '@Two hello' });
  for (let i = 0; i < 200 && hub.workflows.runs.size; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(hub.workflows.runs.size, 0);
  assert.deepEqual(await roster(), [two.id]);
  await send('claude');
  assert.deepEqual(await roster(), [two.id, 'default_claude']);
});

test('old activation settings, complete replies and saved placements survive migration', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'starport-old-activation-'));
  const store = new Store(join(dir, 'hub.sqlite'));
  const chat = provider => store.newChat({ provider, workspace: dir });
  const real = chat('kimi');
  store.message(real.id, 'assistant', 'kimi', '', 'complete', { finalAnswer: 'A real reply' });
  const codebuddy = chat('codebuddy');
  store.message(codebuddy.id, 'assistant', 'codebuddy', 'Another real reply');
  const imported = chat('grok');
  store.db.prepare('INSERT INTO history_imports VALUES(?,?,?,?)').run('grok', 'older', imported.id, imported.created);
  store.message(imported.id, 'assistant', 'grok', 'Imported');
  const maintenance = store.newChat({ provider: 'codex', workspace: dir, options: { desk: { parentChatId: real.id, compaction: true } } });
  store.message(maintenance.id, 'assistant', 'codex', 'Summary');
  const blank = chat('qwen');
  store.message(blank.id, 'assistant', 'qwen', ' \t\n ');
  store.setSetting('world.activatedProviders', ['claude', 'ollama']);
  store.setSetting('world.deletedDefaultCompanions', ['default_ollama']);
  store.setSetting('verification', { deepseek: { ok: true } });
  store.setSetting('world.sceneMigratedV1',false);
  store.setSetting('world.layouts', { default: { ...presetLayout(), residents: [
    { id: 'custom-old', kind: 'vrm', name: 'Old placement', provider: 'antigravity', mode: 'stand', x: 3, z: 2 },
  ] } });
  store.close();
  const { hub, state } = await activationFixture(t, dir);
  const restored = await state();
  assert.deepEqual(restored.activatedProviders, ['claude', 'ollama', 'kimi', 'codebuddy']);
  assert.deepEqual(restored.layout.residents.map(r => [r.id, r.x]), [['custom-old', 3]]);
  assert.deepEqual(hub.store.setting('world.activatedCompanions'), ['default_claude', 'default_kimi', 'default_codebuddy']);
  assert.equal(hub.workflows.companion('default_ollama'), null);
  assert.equal(hub.store.messageById(real.id, hub.store.messages(real.id)[0].id).details.finalAnswer, 'A real reply');
});

test('Ollama conversations activate only an explicitly selected companion', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'starport-ollama-provider-'));
  const { hub, call, send, roster } = await activationFixture(t, dir, async ({ emit }) => emit({ type: 'replace', text: 'OK' }));
  const local = hub.store.newChat({ provider: 'ollama', workspace: dir, options: selectedOptions('ollama') });
  await (await hub.runner.start(local.id, 'hello')).done;
  const reply = hub.store.messages(local.id).at(-1);
  assert.equal(reply.status, 'complete');
  assert.equal(reply.content, 'OK');
  assert.deepEqual(await roster(), []);
  assert.ok(hub.store.setting('world.activatedProviders').includes('ollama'));
  await call('world/companions/seed', 'POST', {});
  assert.equal(hub.workflows.companion('default_ollama'), null);
  assert.deepEqual(await roster(), []);
  const qwen = await call('companions', 'POST', { name: 'Qwen Local', provider: 'ollama', model: 'test-model' });
  await send('ollama', 'hello', { companionId: qwen.id });
  assert.deepEqual(await roster(), [qwen.id]);
});

test('upgrade retires factory Ollama rows and retains edited companions and progress', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'starport-retirement-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const openHub = () => createHub({ port: 0, dataDir: dir });
  let hub = openHub();
  const id = 'default_ollama', kept = 'custom-history', edited = 'custom-edited';
  try {
    const store = hub.store, db = store.db;
    const spec = { name: 'Ollama', builtinKey: id, provider: 'ollama', avatarImage: 'ollama.png' };
    for (const cid of [id, kept, edited]) {
      db.prepare('INSERT INTO companions VALUES(?,?,?,?)').run(cid,
        JSON.stringify({ ...spec, persona: cid === edited ? 'user persona' : '' }), 'today', 'today');
      db.prepare('INSERT INTO companion_bonds(companion_id, points, first_met_at, last_active_at) VALUES(?,?,?,?)')
        .run(cid, cid === kept ? 8 : 0, 'today', 'today');
    }
    // Some installations created the bond table before this optional field existed.
    db.exec('ALTER TABLE companion_bonds DROP COLUMN pending_claude_tea');
    const group = store.group('room');
    db.prepare('INSERT INTO room_members(group_id,companion_id,added) VALUES(?,?,?)').run(group.id,id,'today');
    const layout = { residents: [{id:'comp:'+id}, {companionId:kept}], items:[
      {companionId:'comp:'+id, companionIds:['comp:'+id, 'comp:'+kept]}] };
    store.setSetting('world.sceneMigratedV1',false);
    store.setSetting('world.layouts', { default: layout });
    for (const key of ['world.activatedCompanions','world.defaultRoomWelcomedCompanions']) store.setSetting(key, [id,kept]);
    const template = {members:[{companionId:id,slotId:'legacy'}, {companionId:kept,slotId:kept}],
      calls:{main:['legacy',kept]},workflows:[{assignments:{lead:'legacy'}}],layout};
    store.setSetting('templates.rooms',[template]);
    store.setSetting('templates.builtinDefaultRoom',template);
    for (const key of ['world.activatedProviders','explain.settings','context.settings']) store.setSetting(key,['ollama']);
    store.setSetting('workflows.defaultOllamaRetiredV1',false);
    await hub.close();
    hub = openHub();
    const upgraded = hub.store;
    assert.equal(hub.workflows.companion(id), null);
    for (const table of ['room_members','companion_bonds']) {
      assert.equal(upgraded.db.prepare('SELECT 1 FROM '+table+' WHERE companion_id=?').get(id), undefined);
    }
    assert.equal(upgraded.db.prepare('SELECT points FROM companion_bonds WHERE companion_id=?').get(kept).points,8);
    for (const cid of [kept,edited]) {
      const data = JSON.parse(upgraded.db.prepare('SELECT data FROM companions WHERE id=?').get(cid).data);
      assert.equal(data.builtinKey,undefined);
      assert.equal(data.provider,'ollama');
      assert.equal(data.avatarImage,'');
    }
    assert.equal(hub.workflows.companion(edited).persona,'user persona');
    for (const key of ['world.activatedCompanions','world.welcomedCompanions']) assert.deepEqual(upgraded.setting(key),[kept]);
    assert.deepEqual(upgraded.setting('world.sceneLayout'),{residents:[{companionId:kept}],
      items:[{companionId:'comp:'+kept,companionIds:['comp:'+kept]}]});
    for (const tpl of [...upgraded.setting('templates.rooms'),upgraded.setting('templates.builtinDefaultRoom')]) {
      assert.deepEqual(tpl.members,[{companionId:kept,slotId:kept}]);
      assert.deepEqual(tpl.calls.main,[kept]);
      assert.equal(tpl.workflows[0].assignments.lead,null);
    }
    for (const key of ['world.activatedProviders','explain.settings','context.settings']) assert.deepEqual(upgraded.setting(key),['ollama']);
    assert.equal(upgraded.setting('workflows.defaultOllamaRetiredV1'),true);
    await hub.close();
    hub = openHub();
    assert.equal(hub.workflows.companion(id),null);
    assert.equal(hub.workflows.companion(edited).persona,'user persona');
    // Stale settings can also outlive the companion row itself.
    hub.store.setSetting('world.chatCompanions',{ stale: id, live: kept });
    hub.store.setSetting('workflows.defaultOllamaRetiredV1',false);
    await hub.close();
    hub = openHub();
    assert.deepEqual(hub.store.setting('world.chatCompanions'),{live:kept});
  } finally { await hub.close(); }
});

test('startup serves a replacement ollama.png and removes only the shipped avatar bytes', async t => {
  const { spawnSync } = await import('node:child_process');
  for (const custom of [true,false]) await t.test(custom ? 'user image' : 'historical image', async t => {
    // Use the historical file when available without redistributing the retired artwork.
    const bytes = custom ? Buffer.from('custom avatar') :
      spawnSync('git',['cat-file','blob','bccceddb419c1484b8b382ff6f3101c24690e445'],{cwd:ROOT}).stdout;
    if (!bytes?.length) return t.skip('historical avatar unavailable in this checkout');
    const dir = mkdtempSync(join(tmpdir(),'starport-avatar-upgrade-'));
    const folder = join(dir,'world','companion-avatars');
    mkdirSync(folder,{recursive:true});
    writeFileSync(join(folder,'ollama.png'),bytes);
    const { hub, base } = await activationFixture(t,dir,async () => {});
    const response = await fetch(base+'/api/world/companion-avatar?name=ollama.png',
      {headers:{'X-Hub-Token':hub.token}});
    assert.equal(existsSync(join(folder,'ollama.png')),custom);
    assert.equal(response.status,custom ? 200 : 404);
    if (custom) assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);
  });
});
