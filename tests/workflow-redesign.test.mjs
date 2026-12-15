import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { clearLegacyCompanionRoles, renameDefaultHunyuan } from '../src/workflows/migrate.mjs';
import { adhocPrompt, identity, mainPrompt, requirements } from '../src/workflows/prompts.mjs';

test('legacy role cleanup updates only affected fields and runs once', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE companions (id TEXT PRIMARY KEY, data TEXT);
    CREATE TABLE room_members (group_id TEXT, companion_id TEXT, member_config TEXT);
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
  `);
  const oldRole = 'Claude Code 架构与科研伙伴';
  const saveCompanion = db.prepare('INSERT INTO companions VALUES (?, ?)');
  saveCompanion.run('default_claude', JSON.stringify({ role: oldRole, persona: 'Curious' }));
  saveCompanion.run('custom', JSON.stringify({ role: 'Custom explicit role' }));
  const saveMember = db.prepare('INSERT INTO room_members VALUES (?, ?, ?)');
  saveMember.run('room', 'custom', JSON.stringify({ role: oldRole, model: 'fast' }));
  saveMember.run('room', 'broken', '{previously malformed');
  db.prepare('INSERT INTO settings VALUES (?, ?)').run('workflows.workbenchConfigs',
    JSON.stringify({ default_claude: { role: oldRole, model: 'opus' }, custom: { role: 'Custom explicit role' } }));
  assert.deepEqual(clearLegacyCompanionRoles(db), { companions: 1, roomMembers: 1, workbench: 1 });
  assert.deepEqual(db.prepare('SELECT data FROM companions ORDER BY rowid').all().map(r => JSON.parse(r.data)),
    [{ role: '', persona: 'Curious' }, { role: 'Custom explicit role' }]);
  assert.deepEqual(JSON.parse(db.prepare("SELECT member_config FROM room_members WHERE companion_id = 'custom'").get().member_config),
    { role: '', model: 'fast' });
  const settings = db.prepare('SELECT value FROM settings WHERE key = ?');
  assert.deepEqual(JSON.parse(settings.get('workflows.workbenchConfigs').value),
    { default_claude: { role: '', model: 'opus' }, custom: { role: 'Custom explicit role' } });
  assert.equal(settings.get('workflows.legacyRolesClearedV1').value, 'true');
  assert.deepEqual(clearLegacyCompanionRoles(db), { companions: 0, roomMembers: 0, workbench: 0 });
});

test('renaming the default Hunyuan updates saved names once and preserves custom names and settings', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE companions (id TEXT PRIMARY KEY, data TEXT);
    CREATE TABLE room_members (group_id TEXT, companion_id TEXT, member_config TEXT);
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
  `);
  const id = 'default_codebuddy';
  const legacy = { name: '混元', model: 'hy4-preview' };
  const renamed = { ...legacy, name: 'Hunyuan' };
  const custom = { ...legacy, name: '小混元' };
  const template = { members: [
    { companionId: id, config: legacy },
    { companionId: id, config: custom },
    { companionId: 'custom', config: legacy }
  ] };
  const saveCompanion = db.prepare('INSERT OR REPLACE INTO companions VALUES (?, ?)');
  const saveMember = db.prepare('INSERT INTO room_members VALUES (?, ?, ?)');
  const saveSetting = db.prepare('INSERT INTO settings VALUES (?, ?)');
  saveCompanion.run(id, JSON.stringify(legacy));
  saveCompanion.run('custom', JSON.stringify(legacy));
  saveMember.run('room1', id, JSON.stringify(legacy));
  saveMember.run('room2', id, JSON.stringify(custom));
  saveSetting.run('workflows.workbenchConfigs', JSON.stringify({ [id]: legacy, custom: legacy }));
  saveSetting.run('templates.rooms', JSON.stringify([template]));
  saveSetting.run('templates.builtinDefaultRoom', JSON.stringify(template));

  renameDefaultHunyuan(db);

  const companion = key => JSON.parse(db.prepare('SELECT data FROM companions WHERE id = ?').get(key).data);
  const setting = key => JSON.parse(db.prepare('SELECT value FROM settings WHERE key = ?').get(key).value);
  assert.deepEqual(companion(id), renamed);
  assert.deepEqual(companion('custom'), legacy);
  assert.deepEqual(db.prepare('SELECT member_config FROM room_members ORDER BY group_id').all()
    .map(row => JSON.parse(row.member_config)), [renamed, custom]);
  assert.deepEqual(setting('workflows.workbenchConfigs'), { [id]: renamed, custom: legacy });
  for (const { members } of [setting('templates.rooms')[0], setting('templates.builtinDefaultRoom')]) {
    assert.deepEqual(members.map(member => member.config), [renamed, custom, legacy]);
  }

  saveCompanion.run(id, JSON.stringify(legacy));
  renameDefaultHunyuan(db);
  assert.deepEqual(companion(id), legacy);
});

test('workflow identity and direct mention prompts use names and keep the persona separate from role', () => {
  const companion = { id: 'reviewer', name: 'Reviewer', avatar: '◇', role: 'LEGACY DESCRIPTION', persona: 'CURIOUS PERSONA' };
  const intro = identity(companion, { room: 'Research', title: 'Review', members: [companion] });
  assert.match(intro, /「Reviewer」◇/);
  assert.match(requirements({}, companion), /CURIOUS PERSONA/);
  assert.doesNotMatch(intro, /LEGACY DESCRIPTION/);
  const context = {
    text: '@Reviewer 真棒！@主模型 一起聊聊后续？\n  保留这行空格。',
    rows: [{ companionId: companion.id, companionName: companion.name }, { companionId: 'author', companionName: 'Writer', directReply: true }],
    outputs: [{ output: 'OLD UPSTREAM' }],
    feedback: 'OLD FEEDBACK'
  };
  const prompt = adhocPrompt({ intro, companion, context });
  assert.match(prompt, /## 语气\n.+CURIOUS PERSONA/);
  assert.match(prompt, /需要审批的操作会被自动拒绝/);
  for (const [response, name] of [[prompt, 'Reviewer'], [mainPrompt({ context }), 'Writer']]) {
    assert.match(response, /## 本条消息的收件人\nReviewer、Writer。/);
    assert.ok(response.includes('你是「' + name + '」'));
    assert.ok(response.includes('## 用户这条消息（原文）\n' + context.text));
    assert.ok(response.indexOf('## 本条消息的收件人') < response.indexOf('## 用户这条消息（原文）'));
    assert.match(response, /各自独立回复，本轮不开放伙伴互调/);
    assert.match(response, /不要擅自把讨论当成开工指令/);
    assert.doesNotMatch(response, /本次执行顺序|你的分工|我负责：|OLD UPSTREAM|OLD FEEDBACK|LEGACY DESCRIPTION/);
  }
  const single = adhocPrompt({ intro, companion, context: { ...context, rows: context.rows.slice(0, 1) } });
  assert.doesNotMatch(single, /本条消息的收件人|本轮不开放伙伴互调/);
});

test('workspace menu opens global memory in settings and contains one import button', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const menu = html.match(/<div id="sidebar-more-menu"[^>]*>([\s\S]*?)<\/div>/)[1];
  assert.deepEqual([...menu.matchAll(/<button id="([^"]+)"/g)].map(match => match[1]), [
    'edit-user-profile', 'global-memory', 'connections', 'companion-templates-btn', 'import-conversations', 'mobile-connect',
    'collab-templates-btn', 'workflow-templates-btn'
  ]);
  assert.match(html, /id="settings-memory"/);
  assert.equal((html.match(/id="import-conversations"/g) || []).length, 1);
  assert.doesNotMatch(html, /id="connection-status"/);
});
