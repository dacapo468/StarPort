import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/storage.mjs';
import { Runner } from '../src/runner.mjs';
import { Attachments } from '../src/attachments.mjs';
import { Workflows } from '../src/workflows.mjs';
import { conclusionStep, callLabel, cardText } from '../src/workflows/cards.mjs';
import { buildSwarmRoster, maskCodeForMentions, parseSwarmMentions, swarmVerdict } from '../src/workflows/swarm-run.mjs';
import { builtinCollaboration } from '../src/workflows/collab.mjs';
import { SwarmWorkspaceManager } from '../src/workflows/swarm-worktree.mjs';

const registry = {
  resolve: () => ({ command: process.execPath, prefixArgs: [] }),
  probe: async () => ({ loggedIn: true, nativeAutoReview: true }),
  record() {}
};

const reply = (emit, value) => {
  emit({ type: 'replace', text: value });
  emit({ type: 'final-answer', text: value });
};

const rejects = (promise, status) => assert.rejects(promise, error => error.status === status);

function gitSync(cwd, args) {
  return execFileSync('git', [
    '-C', cwd,
    '-c', 'core.autocrlf=false',
    '-c', 'core.safecrlf=false',
    '-c', 'core.quotepath=false',
    '-c', 'user.name=TestUser',
    '-c', 'user.email=test@example.com',
    ...args
  ], { encoding: 'utf8', windowsHide: true });
}

function initGitRepo(dir, files = { 'README.md': '# Demo\n' }) {
  mkdirSync(dir, { recursive: true });
  gitSync(dir, ['init']);
  // The worktree manager honors repository checkout attributes.
  gitSync(dir, ['config', '--local', 'core.autocrlf', 'false']);
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content);
  }
  gitSync(dir, ['add', '-A']);
  gitSync(dir, ['commit', '-m', 'init']);
  return dir;
}

const explainFailure = card => JSON.stringify({ status: card.status, error: card.failureReason, notes: card.notes, steps: card.steps.map(({ label, status, error }) => ({ label, status, error })) });

function createFixture(t, implementation, { workspaceDir = null, chatSubPath = '' } = {}) {
  const rootTmp = mkdtempSync(join(tmpdir(), 'starport-swarm-'));
  const dataDir = join(rootTmp, 'data');
  mkdirSync(dataDir, { recursive: true });
  const repoDir = workspaceDir ?? initGitRepo(join(rootTmp, 'repo'));
  const chatWorkspace = chatSubPath ? join(repoDir, chatSubPath) : repoDir;
  if (chatWorkspace) mkdirSync(chatWorkspace, { recursive: true });

  const store = new Store(':memory:');
  const impls = { codex: implementation, claude: implementation, ollama: implementation };
  const runner = new Runner(store, registry, () => {}, impls);
  const attachments = new Attachments(store, dataDir);
  runner.attachments = attachments;
  const workflows = new Workflows({ store, runner, dataDir, registry });

  t.after(async () => {
    await workflows.close();
    await runner.close();
    store.close();
    rmSync(rootTmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const room = store.group('蜂群测试');
  const chat = store.newChat({ group_id: room.id, workspace: chatWorkspace, options: { codex: { model: 'test-model' } } });
  const route = (method, path, data) => workflows.handle(method, `/api${path}`, async () => data);
  const request = async (...args) => (await route(...args)).data;
  const companion = (id, name = id, provider = 'codex', access = 'workspace', extra = {}) =>
    workflows.createCompanion({ name, provider, access, model: 'test-model',
      ...(provider === 'deepseek' ? { service: 'deepseek-account' } : {}), ...extra }, { id }).id;
  const mount = (collabId, assignments, extra = {}) =>
    request('PUT', `/chats/${chat.id}/collab`, { collabId, assignments, ...extra });
  const run = (text, extra = {}) =>
    route('POST', `/chats/${chat.id}/collab/run`, { text, ...extra });
  async function finish({ data }) {
    await workflows.runs.get(data.run)?.promise;
    const message = store.messageById(chat.id, data.message.id);
    return { message, card: message.details.workflowRun };
  }

  return { rootTmp, dataDir, repoDir, chatWorkspace, store, runner, workflows, room, chat, route, request, companion, mount, run, finish };
}

test('parseSwarmMentions masks code spans, enforces boundaries, fans out pools, filters self-mentions and resolves unique aliases', () => {
  const template = {
    roles: [
      { id: 'coordinator', name: '协调员', nameEn: 'Coordinator', kind: 'lead' },
      { id: 'worker_1', name: '行动席 1', nameEn: 'Action Seat 1', kind: 'worker', maxParallel: 3 },
      { id: 'worker_2', name: '行动席 2', nameEn: 'Action Seat 2', kind: 'worker', maxParallel: 2 },
      { id: 'worker_3', name: '行动席 3', nameEn: 'Action Seat 3', kind: 'worker', maxParallel: 2 },
      { id: 'verifier', name: '独立验收', nameEn: 'Independent Verifier', kind: 'reviewer' }
    ]
  };
  const seats = new Map([
    ['coordinator', { role: template.roles[0], companionId: 'c_lead', spec: { name: 'Neon' } }],
    ['worker_1', { role: template.roles[1], companionId: 'c_sol', spec: { name: 'Sol' } }],
    ['worker_2', { role: template.roles[2], companionId: 'c_shared', spec: { name: 'SharedBot' } }],
    ['verifier', { role: template.roles[4], companionId: 'c_shared', spec: { name: 'SharedBot' } }]
  ]);
  const roster = buildSwarmRoster({
    template,
    seats,
    mount: { seatParallel: { worker_1: 3, worker_2: 2 } },
    knownCompanions: [{ id: 'c_unassigned', name: 'Ghost' }]
  });

  const sample = [
    '示例代码：`@行动席 1-1` 以及',
    '```js',
    '// @行动席 1-2 不应触发',
    '```',
    '联系邮箱 foo@worker_1.com 与 user@worker_1 不应触发，@worker_1_helper 与 @worker_10 也不应匹配 worker_1。',
    '请@行动席 1负责第一块（内含 `@Sol-3` 代码样例）；',
    '＠Action Seat 1 负责第二块；',
    '@Sol-9 越界不得派工；',
    '@worker_2-2 负责第四块；',
    '@行动席 3 和 @SharedBot 与 @Ghost 属于无效或歧义席位。'
  ].join('\n');

  assert.equal(maskCodeForMentions(sample).length, sample.length);
  const parsed = parseSwarmMentions(sample, roster, { speakerInstanceId: 'coordinator' });
  assert.deepEqual(parsed.dispatches.map(d => [d.instanceId, d.label]), [
    ['worker:worker_1-1', '行动席 1-1'],
    ['worker:worker_1-2', '行动席 1-2'],
    ['worker:worker_2-2', '行动席 2-2']
  ]);
  // Unmasked code block inside segment must remain intact for the worker.
  assert.match(parsed.dispatches[0].segment, /`@Sol-3`/);
  assert.deepEqual(parsed.invalidMentions.map(m => m.handle), ['worker_10', 'Sol-9', '行动席 3', 'SharedBot', 'Ghost']);

  const twoInstances = buildSwarmRoster({ template, seats, mount: { seatParallel: { worker_1: 2 } } });
  const balanced = parseSwarmMentions('@行动席 1 第一项\n@行动席 1 第二项\n@行动席 1 第三项\n@行动席 1 第四项', twoInstances);
  assert.deepEqual(balanced.dispatches.map(d => d.label), ['行动席 1-1', '行动席 1-2', '行动席 1-1', '行动席 1-2']);
  const mixed = parseSwarmMentions('@行动席 1 第一项\n@行动席 1 第二项\n@行动席 1-2 第三项\n@行动席 1-2 第四项', twoInstances);
  assert.deepEqual(mixed.dispatches.map(d => d.label), ['行动席 1-1', '行动席 1-1', '行动席 1-2', '行动席 1-2']);
  assert.deepEqual(parseSwarmMentions('稍后可由 `@行动席 2-1` 联调', twoInstances).dispatches, []);

  // Self-excitation filtering: worker_1-1 mentioning itself is ignored, pool mention picks sibling.
  const selfParsed = parseSwarmMentions('@行动席 1-1 我自己；@行动席 1 交给兄弟；@协调员 汇报进展', roster, {
    speakerInstanceId: parsed.dispatches[0].instanceId
  });
  assert.deepEqual(selfParsed.dispatches.map(d => d.label), ['行动席 1-2']);
  assert.deepEqual(selfParsed.barriers.map(b => b.instanceId), ['coordinator']);
});

test('seatParallel validates positive integers, survives backups and is removed on a switch away from swarm', async t => {
  const f = createFixture(t, async ({ prompt, contextTools, emit }) => {
    if (prompt.includes('位置是「总指挥」')) {
      const call = await contextTools.call('starport_companion_call', { companion: 'builder', task: '兼容旧编排' });
      await contextTools.call('starport_companion_wait', { callId: call.callId, seconds: 3 });
      return reply(emit, '军师总指挥完成');
    }
    reply(emit, '执行完成');
  });

  const { store, workflows, request, companion, mount, finish } = f;
  const records = workflows.collaborationStore;
  const project = store.workbench.create({ name: 'SwarmProj', workspaces: [f.repoDir] });
  const pChat = store.newChat({ workspace: f.repoDir, project_id: project.id, project_bound: 1, world_visible: 0 });
  const c1 = companion('c1', 'Neon'), c2 = companion('c2', 'Sol'), c3 = companion('c3', 'Astra');
  const huge = '900719925474099300003';

  // 1. Legacy builtin_all_hands row in DB runs seamlessly under new display name '军师点头再动手'
  store.db.prepare('INSERT INTO collaboration_mounts VALUES(?,?,?,?,?,?)').run(
    'cm_legacy_hands', f.chat.id, 'builtin_all_hands',
    JSON.stringify({ assignments: { commander: c1, scout: null, builder: c2, inspector: null }, active: true, overrides: {} }),
    '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'
  );
  assert.equal(records.template('builtin_all_hands').name, '军师点头再动手');
  assert.equal(records.template('builtin_all_hands').nameEn, 'Scout, aim, fire!');
  const swarmDefault = builtinCollaboration('builtin_swarm');
  records.writeTemplate('builtin_swarm', { ...swarmDefault, nameEn: "All hands! / Let's roll!", description: '保留用户编辑' });
  assert.equal(records.template('builtin_swarm').nameEn, "All hands! Let's roll!");
  assert.equal(records.template('builtin_swarm').description, '保留用户编辑');
  records.writeTemplate('builtin_swarm', { ...swarmDefault, nameEn: 'Custom / team' });
  assert.equal(records.template('builtin_swarm').nameEn, 'Custom / team');
  store.db.prepare('DELETE FROM collaborations WHERE id=?').run('builtin_swarm');

  const allHands = builtinCollaboration('builtin_all_hands');
  records.writeTemplate('builtin_all_hands', { ...allHands, name: '伙计们！出动！', nameEn: "All hands! / Let's roll!", description: '保留用户编辑' });
  assert.equal(records.template('builtin_all_hands').name, allHands.name);
  const migrated = JSON.parse(f.workflows.db.prepare('SELECT data FROM collaborations WHERE id=?').get('builtin_all_hands').data);
  assert.equal(migrated.nameEn, allHands.nameEn);
  assert.equal(migrated.description, '保留用户编辑');
  records.writeTemplate('builtin_all_hands', { ...allHands, name: '自定义队伍', nameEn: 'Custom team' });
  assert.equal(records.template('builtin_all_hands').name, '自定义队伍');
  assert.equal(records.template('builtin_all_hands').nameEn, 'Custom team');
  records.writeTemplate('builtin_all_hands', allHands);
  const legacyRun = await f.route('POST', '/collab-mounts/cm_legacy_hands/run', { text: '验证旧挂载零迁移兼容' });
  assert.equal(legacyRun.status, 202);
  const legacyRes = await finish(legacyRun);
  assert.equal(legacyRes.card.status, 'done');
  assert.match(legacyRes.message.content, /军师点头再动手/);

  // 2. Non-empty omission iron rule & strict validation for seatParallel
  await rejects(mount('builtin_erwin_levi', { erwin: c1, levi: c2 }, { seatParallel: { levi: 2 } }), 400);
  await rejects(mount('builtin_swarm', { coordinator: c1, worker_1: c2 }, { seatParallel: { coordinator: 2 } }), 400);
  await rejects(mount('builtin_swarm', { coordinator: c1, worker_1: c2 }, { seatParallel: { worker_1: 0 } }), 400);
  await rejects(mount('builtin_swarm', { coordinator: c1, worker_1: c2 }, { seatParallel: { worker_1: '1e20' } }), 400);
  await rejects(mount('builtin_swarm', { coordinator: c1, worker_1: c2 }, { seatParallel: { worker_1: null } }), 400);

  const defaultPref = await request('PUT', '/workbench/collab-preferences/builtin_swarm', {
    projectId: project.id,
    assignments: { coordinator: c1, worker_1: c2 }
  });
  assert.equal(Object.hasOwn(defaultPref, 'seatParallel'), false);
  assert.equal(Object.hasOwn(records.resolvedSeats('builtin_swarm', { projectId: project.id }), 'seatParallel'), false);

  const withCap = await request('PUT', '/workbench/collab-preferences/builtin_swarm', {
    projectId: project.id,
    seatParallel: { worker_1: huge, worker_2: '005' }
  });
  assert.deepEqual(withCap.seatParallel, { worker_1: huge, worker_2: 5 });

  // Changing or clearing partner assignment keeps seatParallel
  const swapped = await request('PUT', `/chats/${pChat.id}/collab`, {
    collabId: 'builtin_swarm',
    assignments: { coordinator: c1, worker_1: c3, worker_2: null },
    overrides: { maxCalls: 28, maxParallel: huge }
  });
  assert.deepEqual(swapped.seatParallel, { worker_1: huge, worker_2: 5 });
  assert.deepEqual(swapped.overrides, { maxCalls: 28, maxParallel: huge });

  // Clearing seatParallel with {} omits the key completely
  const cleared = await request('PUT', `/chats/${pChat.id}/collab`, {
    collabId: 'builtin_swarm',
    seatParallel: {}
  });
  assert.equal(Object.hasOwn(cleared, 'seatParallel'), false);
  // Restore custom cap for backup test
  await request('PUT', `/chats/${pChat.id}/collab`, {
    collabId: 'builtin_swarm',
    seatParallel: { worker_1: huge, worker_2: 5 }
  });

  // 3. Custom swarm template switching engine clamps overrides & strips seatParallel; missing workers yields 409
  const customSwarm = await request('POST', '/collaborations', {
    name: '自定蜂群',
    engine: 'swarm',
    roles: [
      { id: 'lead', name: '协调', kind: 'lead', required: true, prompt: '统筹', visibility: 'conversation' },
      { id: 'w1', name: '行动', kind: 'worker', required: false, prompt: '施工', visibility: 'conversation', maxParallel: huge }
    ],
    links: [{ from: 'lead', to: 'w1', action: 'delegate' }]
  });
  const exported = await request('GET', `/collaborations/${customSwarm.id}/export`);
  const { collaborations: [imported] } = await request('POST', '/collaborations/import', exported);
  assert.equal(imported.roles.find(role => role.id === 'w1').maxParallel, huge);
  const cmCustom = await request('POST', `/chats/${f.chat.id}/collabs`, {
    collabId: imported.id,
    assignments: { lead: c1, w1: null },
    seatParallel: { w1: 4 },
    overrides: { maxCalls: 30, maxParallel: 8, maxDepth: 3 }
  });
  await assert.rejects(
    f.route('POST', `/collab-mounts/${cmCustom.id}/run`, { text: '无行动席应 409' }),
    err => err.status === 409 && /请至少安排一个行动席/.test(err.message)
  );

  await request('PATCH', `/collaborations/${imported.id}`, {
    engine: 'orchestrate',
    policy: { maxCalls: 10, maxParallel: 3 }
  });
  const clampedMount = records.mountById(cmCustom.id);
  assert.equal(Object.hasOwn(clampedMount, 'seatParallel'), false);
  assert.deepEqual(clampedMount.overrides, { maxCalls: 30, maxParallel: 8, maxDepth: 3 });

  // 4. Workbench backup & restore preserves seatParallel and swarm overrides
  const backup = store.export();
  const destStore = new Store(':memory:');
  t.after(() => destStore.close());
  destStore.import(backup);
  const destRunner = new Runner(destStore, registry, () => {}, {});
  const destWf = new Workflows({ store: destStore, runner: destRunner, dataDir: f.dataDir, registry });
  t.after(async () => { await destWf.close(); await destRunner.close(); });

  const restoredSeats = destWf.collaborationStore.resolvedSeats('builtin_swarm', { projectId: project.id });
  assert.deepEqual(restoredSeats.seatParallel, { worker_1: huge, worker_2: 5 });
  const restoredChat = destStore.list('workbench').chats.find(c => c.project_id === project.id);
  assert.ok(restoredChat);
  const restoredMount = destWf.collaborationStore.mountForChatAndCollab(restoredChat.id, 'builtin_swarm');
  assert.deepEqual(restoredMount.seatParallel, { worker_1: huge, worker_2: 5 });
  assert.deepEqual(restoredMount.overrides, { maxCalls: 28, maxParallel: huge });
});

test('huge swarm caps allow ten concurrent workers and keep the roster and execution bounded by budget', async t => {
  const huge = '9'.repeat(320);
  const workspace = mkdtempSync(join(tmpdir(), 'starport-swarm-budget-'));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const startedWorkers = [];
  let active = 0;
  let peak = 0;
  const release = Promise.withResolvers();
  const f = createFixture(t, async ({ goalObjective, emit }) => {
    if (goalObjective.includes('位置是「协调员」')) {
      if (goalObjective.includes('## 派工或直接收口')) {
        assert.match(goalObjective, /@行动席 1-12/);
        assert.doesNotMatch(goalObjective, /@行动席 1-13/);
        const tasks = Array.from({ length: 12 }, (_, index) => `@行动席 1-${index + 1} 执行任务`);
        return reply(emit, tasks.join('\n'));
      }
      return reply(emit, '收口完成');
    }
    startedWorkers.push(goalObjective.match(/位置是「(行动席 1-\d+)」/)[1]);
    peak = Math.max(peak, ++active);
    if (active === 10) release.resolve();
    await release.promise;
    active--;
    reply(emit, '执行完成');
  }, { workspaceDir: workspace });
  const deadline = setTimeout(release.resolve, 5000);
  t.after(() => clearTimeout(deadline));
  await f.mount('builtin_swarm', {
    coordinator: f.companion('lead'),
    worker_1: f.companion('worker', 'Sol', 'codex', 'readonly', { options: { permissionMode: 'read-only' } })
  }, { seatParallel: { worker_1: huge }, overrides: { maxCalls: 12, maxParallel: huge } });
  const { card } = await f.finish(await f.run('大并发与总预算'));
  assert.equal(card.status, 'done', explainFailure(card));
  assert.equal(peak, 10);
  assert.deepEqual(new Set(startedWorkers), new Set(Array.from({ length: 10 }, (_, index) => `行动席 1-${index + 1}`)));
  assert.equal(card.steps.length, 12);
  assert.ok(card.notes.some(note => note.includes('预算上限')));
});

test('swarm dispatches individual workers with arbitrarily large seat and call limits', async t => {
  const huge = '9'.repeat(350);
  const f = createFixture(t, async ({ goalObjective, emit }) => {
    if (goalObjective.includes('## 派工或直接收口')) {
      assert.match(goalObjective, new RegExp('并发上限 ' + huge));
      return reply(emit, `@行动席 1-${huge} 指定工位。\n@行动席 1 自动分配工位。`);
    }
    return reply(emit, '完成');
  });
  await f.mount('builtin_swarm', {
    coordinator: f.companion('lead'),
    worker_1: f.companion('worker', 'Sol', 'codex', 'readonly', { options: { permissionMode: 'read-only' } })
  }, { seatParallel: { worker_1: huge }, overrides: { maxCalls: huge, maxParallel: huge } });
  const { card } = await f.finish(await f.run('大调用预算'));
  assert.equal(card.status, 'done', explainFailure(card));
  const workers = card.steps.filter(step => step.label.startsWith('行动席'));
  assert.equal(workers.length, 2);
  assert.deepEqual(new Set(workers.map(step => step.label)), new Set([`行动席 1-${huge}`, '行动席 1-1']));
});

test('swarm rejects numbered seat IDs and names that can also address another action seat', async t => {
  const f = createFixture(t);
  const template = builtinCollaboration('builtin_swarm');
  const roles = template.roles.map(role => role.id === 'worker_1' ? {...role, name: 'W'} : role);
  const valid = {...template, roles};
  const saved = await f.request('POST', '/collaborations', valid);
  for (const [field, value] of [['id', 'w-1'], ['name', 'w-2'], ['nameEn', 'W-003'], ['name', 'WORKER_1-4']]) {
    const conflicting = {
      ...valid,
      roles: roles.map(role => role.id === 'coordinator' ? {...role, [field]: value} : role),
      links: field === 'id' ? valid.links.map(link => link.from === 'coordinator' ? {...link, from: value} : link) : valid.links,
      result: field === 'id' ? {...valid.result, synthesizer: value} : valid.result
    };
    const invalid = error => error.status === 400 && error.message.includes(value) && error.message.includes('修改');
    await assert.rejects(f.request('POST', '/collaborations', conflicting), invalid);
    await assert.rejects(f.request('PATCH', `/collaborations/${saved.id}`, conflicting), invalid);
    await assert.rejects(f.request('POST', '/collaborations/import', {
      format: 'starport-collaboration', schemaVersion: 1, ...conflicting
    }), invalid);
  }
  assert.deepEqual(f.workflows.collaborationStore.template(saved.id).roles, saved.roles);
});

for (const collidingSeat of ['coordinator', 'reviewer']) {
  test(`legacy swarm dispatches a numbered action seat when it matches the ${collidingSeat} ID`, async t => {
    const leadId = collidingSeat === 'coordinator' ? 'w-1' : 'lead';
    const reviewerId = collidingSeat === 'reviewer' ? 'w-1' : 'review';
    const request = '完成首次任务并交给验收席';
    let workerPrompt = '';
    const f = createFixture(t, async ({ goalObjective, emit }) => {
      if (goalObjective.includes('位置是「协调员」')) {
        return reply(emit, goalObjective.includes('## 派工或直接收口') ? '@W-1 落实子任务。' : '收口完成。');
      }
      if (goalObjective.includes('位置是「验收席」')) return reply(emit, '验收：通过');
      workerPrompt = goalObjective;
      return reply(emit, '子任务完成。');
    });
    const templateId = 'legacy-swarm';
    // Simulate a template stored before the new name validation.
    const defaults = builtinCollaboration('builtin_swarm');
    f.workflows.collaborationStore.writeTemplate(templateId, {
      ...defaults,
      name: '同名工位测试',
      engine: 'swarm',
      roles: [
        { id: leadId, name: '协调员', kind: 'lead', required: true, prompt: '协调任务', visibility: 'conversation' },
        { id: 'w', name: 'W', kind: 'worker', required: true, prompt: '完成任务', visibility: 'isolated' },
        { id: reviewerId, name: '验收席', kind: 'reviewer', required: true, prompt: '验收任务', visibility: 'conversation' }
      ],
      links: [{ from: leadId, to: 'w', action: 'delegate' }],
      policy: { ...defaults.policy, blindReview: false },
      result: { ...defaults.result, synthesizer: leadId }
    });
    const exported = await f.request('GET', `/collaborations/${templateId}/export`);
    assert.ok(exported.roles.some(role => role.id === 'w-1'));
    await f.mount(templateId, {
      [leadId]: f.companion('lead'),
      w: f.companion('worker'),
      [reviewerId]: f.companion('review')
    });
    const { card } = await f.finish(await f.run(request));
    assert.equal(card.status, 'passed', explainFailure(card));
    const steps = [leadId, 'w', reviewerId].map(roleId => card.steps.find(step => step.roleId === roleId));
    assert.ok(steps.every(step => step?.deskChatId));
    assert.equal(new Set(steps.map(step => step.deskChatId)).size, 3);
    assert.match(workerPrompt, new RegExp(`## 用户的本次要求\n${request}`));
    assert.doesNotMatch(workerPrompt, /本轮续用同一工位/);
    assert.equal(steps[1].label, 'W-1');
    const warnings = card.swarmBoard.filter(entry => entry.kind === 'system' && entry.text.includes('点名冲突'));
    assert.equal(warnings.length, 1);
    assert.match(warnings[0].text, /@w-1/);
    assert.ok(warnings[0].seq < card.swarmBoard.find(entry => entry.kind === 'post').seq);
  });
}

test('coordinator direct answer concludes in 1 turn and invalid first-turn @ triggers one correction turn', async t => {
  let correctionPrompt;
  const f = createFixture(t, async ({ goalObjective, emit }) => {
    if (goalObjective.includes('## 用户的本次要求\n简单问答直出')) {
      return reply(emit, '我负责：直接回答问题。\n这是一个无需派工的直接结论。');
    }
    if (goalObjective.includes('位置是「协调员」')) {
      if (goalObjective.includes('## 派工或直接收口')) {
        return reply(emit, '我负责：派发任务。\n@worker_9 请处理未分配席位任务。');
      }
      if (goalObjective.includes('## 系统纠偏提示')) {
        correctionPrompt = goalObjective;
        return reply(emit, '我负责：纠偏改派。\n@行动席 1-1 请处理已分配席位任务。');
      }
      return reply(emit, '我负责：收口。\n纠偏后最终汇总完成。');
    }
    if (goalObjective.includes('位置是「行动席 1-1」')) {
      return reply(emit, '我负责：落实子任务。\n已完成处理。');
    }
    return reply(emit, '我负责：收口。\n纠偏后最终汇总完成。');
  });

  await f.mount('builtin_swarm', {
    coordinator: f.companion('lead', 'Neon'),
    worker_1: f.companion('w1', 'Sol'),
    worker_2: f.companion('w2', 'Ada')
  }, { seatParallel: { worker_2: 1 } });

  const direct = await f.finish(await f.run('简单问答直出'));
  assert.equal(direct.card.status, 'done', explainFailure(direct.card));
  assert.equal(direct.card.steps.length, 1);
  assert.equal(direct.card.steps[0].isSwarmConclusion, true);
  assert.equal(conclusionStep(direct.card), direct.card.steps[0]);

  const corrected = await f.finish(await f.run('测试首轮点错席位自动纠偏'));
  assert.equal(corrected.card.status, 'done', explainFailure(corrected.card));
  const handles = '@行动席 1-1 … @行动席 1-3、@行动席 2-1';
  assert.ok(correctionPrompt?.includes(`请改用已分配的行动席句柄（${handles}）`), 'the correction prompt offers available handles before any worker starts');
  assert.ok(corrected.card.swarmBoard.some(e => e.kind === 'system' && e.text.includes(`当前可用行动席实例：${handles}。`)));
  assert.equal(conclusionStep(corrected.card)?.isSwarmConclusion, true);
  assert.match(conclusionStep(corrected.card)?.output || '', /纠偏后最终汇总完成|已完成处理/);
});

test('untraced worktree snapshot captures dirty+untracked files, excludes .starport/nested git, isolates roomDirs (P0-1/P0-3), binds node_modules junctions and cleans up cleanly', async t => {
  const rootTmp = mkdtempSync(join(tmpdir(), 'starport-swarm-wt-'));
  const repoDir = initGitRepo(join(rootTmp, 'monorepo'), {
    'tracked.txt': 'clean-v1\n',
    'staged.txt': 'staged-v1\n',
    'packages/app/index.js': 'export const base = 1;\n'
  });
  const extraMounted = join(rootTmp, 'extra-secret-folder');
  mkdirSync(extraMounted, { recursive: true });
  writeFileSync(join(extraMounted, 'secret.txt'), 'top-secret');

  // Prepare dirty tracked, staged, untracked, .starport, nested .git, and node_modules
  writeFileSync(join(repoDir, 'staged.txt'), 'staged-dirty\n');
  gitSync(repoDir, ['add', 'staged.txt']);
  writeFileSync(join(repoDir, 'tracked.txt'), 'unstaged-dirty\n');
  writeFileSync(join(repoDir, 'packages/app/untracked.txt'), 'untracked-draft\n');
  mkdirSync(join(repoDir, '.starport/history'), { recursive: true });
  writeFileSync(join(repoDir, '.starport/history/root.md'), 'root-archive');
  mkdirSync(join(repoDir, 'packages/app/.starport/history'), { recursive: true });
  writeFileSync(join(repoDir, 'packages/app/.starport/history/sub.md'), 'sub-archive');

  const nestedRepo = join(repoDir, 'packages/app/vendor-git');
  initGitRepo(nestedRepo, { 'nested.txt': 'nested-repo-file\n' });

  mkdirSync(join(repoDir, 'node_modules/root-pkg'), { recursive: true });
  writeFileSync(join(repoDir, 'node_modules/root-pkg/index.js'), 'module.exports = "root-nm";');
  mkdirSync(join(repoDir, 'packages/app/node_modules/sub-pkg'), { recursive: true });
  writeFileSync(join(repoDir, 'packages/app/node_modules/sub-pkg/index.js'), 'module.exports = "sub-nm";');

  const headBefore = gitSync(repoDir, ['rev-parse', 'HEAD']).trim();
  const statusBefore = gitSync(repoDir, ['status', '--porcelain=v1']);
  const stashBefore = gitSync(repoDir, ['for-each-ref', 'refs/stash']);

  const seenDesks = [];
  const barrier = Promise.withResolvers();
  let workersEntered = 0;

  const f = createFixture(t, async ({ prompt, cwd, roomDirs, options, contextTools, emit }) => {
    seenDesks.push({ cwd, roomDirs, worktreeOpt: options.worktree, hasCallTool: !!contextTools?.definitions?.some(d => d.name === 'starport_companion_call') });

    if (prompt.includes('位置是「协调员」')) {
      if (!prompt.includes('公共留言板最新动态')) {
        return reply(emit, '我负责：并行派发两个行动席实例。\n@行动席 1-1 修改 tracked 与 moduleA\n@行动席 1-2 修改 untracked 与 moduleB');
      }
      return reply(emit, '我负责：汇总交付。\n两路并行改动均已合入。');
    }

    if (prompt.includes('位置是「行动席 1-1」') || prompt.includes('位置是「行动席 1-2」')) {
      if (++workersEntered === 2) barrier.resolve();
      await barrier.promise;

      // Verify live repo is completely untouched during parallel execution
      assert.equal(readFileSync(join(repoDir, 'tracked.txt'), 'utf8'), 'unstaged-dirty\n');
      assert.equal(gitSync(repoDir, ['status', '--porcelain=v1']), statusBefore);
      assert.equal(gitSync(repoDir, ['for-each-ref', 'refs/stash']), stashBefore);

      // Verify roomDirs equals [swarmRoot] (monorepo worktree top-level) and NEVER exposes live repoDir or extraMounted!
      assert.equal(roomDirs.length, 1);
      const wtTop = roomDirs[0];
      assert.notEqual(wtTop.toLowerCase(), repoDir.toLowerCase());
      assert.ok(!roomDirs.some(d => d.toLowerCase().includes('extra-secret-folder')));

      // Verify dirty, staged, untracked & node_modules junctions are visible, while .starport & nested git are excluded
      assert.equal(readFileSync(join(wtTop, 'tracked.txt'), 'utf8'), 'unstaged-dirty\n');
      assert.equal(readFileSync(join(wtTop, 'staged.txt'), 'utf8'), 'staged-dirty\n');
      assert.equal(readFileSync(join(cwd, 'untracked.txt'), 'utf8'), 'untracked-draft\n');
      assert.equal(readFileSync(join(wtTop, 'node_modules/root-pkg/index.js'), 'utf8'), 'module.exports = "root-nm";');
      assert.equal(readFileSync(join(cwd, 'node_modules/sub-pkg/index.js'), 'utf8'), 'module.exports = "sub-nm";');
      assert.equal(existsSync(join(wtTop, '.starport/history/root.md')), false);
      assert.equal(existsSync(join(cwd, 'vendor-git/nested.txt')), false);

      if (prompt.includes('位置是「行动席 1-1」')) {
        writeFileSync(join(wtTop, 'tracked.txt'), 'unstaged-dirty + worker1\n');
        writeFileSync(join(cwd, 'moduleA.js'), 'export const a = 11;\n');
        return reply(emit, '我负责：完成 moduleA。');
      } else {
        writeFileSync(join(cwd, 'untracked.txt'), 'untracked-draft + worker2\n');
        writeFileSync(join(cwd, 'moduleB.js'), 'export const b = 22;\n');
        return reply(emit, '我负责：完成 moduleB。');
      }
    }

    reply(emit, '完成');
  }, { workspaceDir: repoDir, chatSubPath: 'packages/app' });

  t.after(() => rmSync(rootTmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  f.store.addChatFolder(f.chat.id, extraMounted);

  const lead = f.companion('lead', 'Neon');
  const claudeWorker = f.companion('w1', 'ClaudeWorker', 'claude', 'full', {
    gears: [{ id: 'sonnet', name: 'Sonnet', provider: 'claude', model: 'claude-sonnet-4-6' }]
  });
  f.runner.preferences.remember('claude', { worktree: true, permissionMode: 'bypassPermissions' });

  await f.mount('builtin_swarm', { coordinator: lead, worker_1: claudeWorker }, { seatParallel: { worker_1: 2 } });
  const started = await f.run('并行开发 moduleA 和 moduleB');
  const { card } = await f.finish(started);

  assert.equal(card.status, 'failed', explainFailure(card));
  assert.ok(seenDesks.every(d => d.hasCallTool === false));
  assert.ok(seenDesks.filter(d => d.worktreeOpt !== undefined).every(d => d.worktreeOpt === false));

  // The whole batch is withheld and the preserved snapshot contains both workers’ changes.
  assert.equal(gitSync(repoDir, ['rev-parse', 'HEAD']).trim(), headBefore);
  assert.equal(gitSync(repoDir, ['for-each-ref', 'refs/stash']), stashBefore);
  assert.equal(readFileSync(join(repoDir, 'tracked.txt'), 'utf8'), 'unstaged-dirty\n');
  const snapshot = join(f.dataDir, 'swarm-preserved', started.data.run);
  assert.ok(existsSync(join(snapshot, 'tracked.txt')), explainFailure(card));
  assert.equal(readFileSync(join(snapshot, 'tracked.txt'), 'utf8'), 'unstaged-dirty + worker1\n');
  const manifest = join(snapshot, 'manifest.json');
  assert.deepEqual(JSON.parse(readFileSync(manifest, 'utf8')).outOfScope, ['tracked.txt']);
  assert.ok(card.notes.some(note => note.includes('本批次未写回：tracked.txt')));
  assert.ok(card.notes.some(note => note.includes(manifest)));
  assert.equal(readFileSync(join(repoDir, 'packages/app/untracked.txt'), 'utf8'), 'untracked-draft\n');
  assert.equal(existsSync(join(repoDir, 'packages/app/moduleA.js')), false);
  assert.equal(existsSync(join(repoDir, 'packages/app/moduleB.js')), false);
  assert.equal(readFileSync(join(snapshot, 'packages/app/untracked.txt'), 'utf8'), 'untracked-draft + worker2\n');
  assert.equal(readFileSync(join(snapshot, 'packages/app/moduleA.js'), 'utf8'), 'export const a = 11;\n');
  assert.equal(readFileSync(join(snapshot, 'packages/app/moduleB.js'), 'utf8'), 'export const b = 22;\n');
  assert.equal(readFileSync(join(repoDir, '.starport/history/root.md'), 'utf8'), 'root-archive');
  assert.equal(readFileSync(join(repoDir, 'packages/app/.starport/history/sub.md'), 'utf8'), 'sub-archive');
  assert.equal(readFileSync(join(repoDir, 'node_modules/root-pkg/index.js'), 'utf8'), 'module.exports = "root-nm";');
  assert.equal(readFileSync(join(repoDir, 'packages/app/node_modules/sub-pkg/index.js'), 'utf8'), 'module.exports = "sub-nm";');
  assert.equal(existsSync(join(f.dataDir, 'swarm-worktrees', started.data.run)), false);
  const wtList = gitSync(repoDir, ['worktree', 'list']);
  assert.equal(wtList.trim().split(/\r?\n/).length, 1);
});

test('multi-seat mixed swarm supports horizontal @ wakeups, mailbox merging on busy instances, persistent native sessions and incremental boardCursor', async t => {
  const sessionsSeen = new Map();
  const w2Prompts = [];
  const w2Started = Promise.withResolvers();
  const bothPostedToW2 = Promise.withResolvers();

  const f = createFixture(t, async ({ goalObjective, session, ephemeral, roomDirs, emit }) => {
    // At repo root (no subPath), roomDirs must be completely empty!
    assert.deepEqual(roomDirs, []);
    assert.equal(ephemeral, false);
    assert.ok(goalObjective.includes('如 `@行动席 2-1`。'));

    if (goalObjective.includes('位置是「协调员」')) {
      if (!session) emit({ type: 'session', id: 'sess-coord', ephemeral });
      else assert.equal(session, 'sess-coord');
      if (goalObjective.includes('## 派工或直接收口')) {
        return reply(emit, '我负责：分派前后端。\n@行动席 1 写接口契约\n@行动席 1 写辅助工具\n@行动席 2-1 先搭验证脚手架');
      }
      return reply(emit, '我负责：最终收口。\n前后端与契约对表完毕。');
    }

    if (goalObjective.includes('位置是「行动席 1-1」')) {
      if (!session) {
        emit({ type: 'session', id: 'sess-w1-1', ephemeral });
        await w2Started.promise;
        return reply(emit, '我负责：起草接口 v1。\n@行动席 2-1 请核对字段 userId 类型。');
      }
      assert.equal(session, 'sess-w1-1');
      sessionsSeen.set('w1-1-resumed', session);
      assert.match(goalObjective, /续用同一工位/);
      assert.match(goalObjective, /已确认 userId 用 string/);
      return reply(emit, '我负责：锁定接口 v2。\n已按 string 完成锁定。');
    }

    if (goalObjective.includes('位置是「行动席 1-2」')) {
      emit({ type: 'session', id: 'sess-w1-2', ephemeral });
      await w2Started.promise;
      return reply(emit, '我负责：写辅助函数。\n@行动席 2-1 也请顺便确认时间格式 ISO8601。');
    }

    if (goalObjective.includes('位置是「行动席 2-1」')) {
      w2Prompts.push(goalObjective);
      if (!session) {
        emit({ type: 'session', id: 'sess-w2-1', ephemeral });
        w2Started.resolve();
        await bothPostedToW2.promise;
        return reply(emit, '我负责：脚手架就绪。');
      }
      assert.equal(session, 'sess-w2-1');
      // Both @ mentions from 1-1 and 1-2 while 2-1 was busy MUST be merged into this single continued turn!
      return reply(emit, '我负责：核对契约。\n@行动席 1-1 已确认 userId 用 string，时间用 ISO8601。');
    }

    reply(emit, '完成');
  });

  const lead = f.companion('lead', 'Neon'), sol = f.companion('sol', 'Sol'), astra = f.companion('astra', 'Astra');
  await f.mount('builtin_swarm', { coordinator: lead, worker_1: sol, worker_2: astra }, {
    seatParallel: { worker_1: 2, worker_2: 1 },
    overrides: { maxParallel: 3, maxCalls: 12 }
  });

  const started = await f.run('前后端横向对表');
  const board = f.workflows.runs.get(started.data.run).card.details.workflowRun.swarmBoard;
  const senders = new Set();
  Object.defineProperty(board, 'push', {
    value(entry) {
      const length = Array.prototype.push.call(this, entry);
      if (entry.roleId === 'worker_1' && entry.mentions?.includes('行动席 2-1')) {
        senders.add(entry.instanceId);
        // The scheduler enqueues the mentions synchronously after posting.
        if (senders.size === 2) bothPostedToW2.resolve();
      }
      return length;
    }
  });

  const { card } = await f.finish(started);
  assert.equal(card.status, 'done', JSON.stringify({
    error: card.error || card.failureReason,
    notes: card.notes,
    steps: card.steps.map(({ instanceId, status, error }) => ({ instanceId, status, error }))
  }, null, 2));
  assert.equal(sessionsSeen.get('w1-1-resumed'), 'sess-w1-1');
  // 2-1 ran Turn 1 (initial) + Turn 2 (merged mailbox from 1-1 and 1-2) = 2 turns total instead of 3!
  assert.equal(w2Prompts.length, 2);
  const mailbox = w2Prompts[1].split('点名交给你的任务\n')[1];
  assert.match(mailbox, /userId/);
  assert.match(mailbox, /ISO8601/);
  assert.doesNotMatch(w2Prompts[1], /先搭验证脚手架/);
  // w1-1 ran twice on the exact same deskChatId
  const w11Steps = card.steps.filter(s => s.instanceLabel === '行动席 1-1');
  assert.equal(w11Steps.length, 2);
  assert.equal(w11Steps[0].deskChatId, w11Steps[1].deskChatId);
  assert.match(callLabel(w11Steps[1]), /Astra（行动席 2-1.*） → Sol（行动席 1-1.*） · 第 2 次/);
  assert.match(callLabel(w11Steps[1], 'en'), /Action Seat 2-1.*Action Seat 1-1.*Call 2/);
  assert.match(cardText(card), /前后端与契约对表完毕/);
});

test('staging pre-merge conflict is resolved by coordinator editing files directly, verified and written back', async t => {
  const f = createFixture(t, async ({ goalObjective, cwd, emit }) => {
    if (goalObjective.includes('位置是「协调员」')) {
      if (goalObjective.includes('预合并冲突化解')) {
        const conflicted = readFileSync(join(cwd, 'README.md'), 'utf8');
        assert.match(conflicted, /<<<<<<< /);
        writeFileSync(join(cwd, 'README.md'), '# Demo\nLine from 1-1\nLine from 1-2\n');
        return reply(emit, '我负责：化解 README.md 合并冲突。\n已合并双方段落并清除冲突标记。');
      }
      if (goalObjective.includes('## 派工或直接收口')) {
        return reply(emit, '我负责：派发任务。\n@行动席 1-1 补充第一段\n@行动席 1-2 补充第二段\n@行动席 1-3 新增 changelog.md');
      }
      return reply(emit, '我负责：汇总交付。\n冲突已解并通过独立验收。');
    }

    if (goalObjective.includes('位置是「行动席 1-1」')) {
      writeFileSync(join(cwd, 'README.md'), '# Demo\nLine from 1-1\n');
      return reply(emit, '我负责：写入 1-1 段落。');
    }
    if (goalObjective.includes('位置是「行动席 1-2」')) {
      writeFileSync(join(cwd, 'README.md'), '# Demo\nLine from 1-2\n');
      return reply(emit, '我负责：写入 1-2 段落。');
    }
    if (goalObjective.includes('位置是「行动席 1-3」')) {
      writeFileSync(join(cwd, 'changelog.md'), 'v1.1 released\n');
      return reply(emit, '我负责：新增 changelog.md。');
    }
    if (goalObjective.includes('位置是「独立验收」')) {
      assert.equal(readFileSync(join(cwd, 'README.md'), 'utf8'), '# Demo\nLine from 1-1\nLine from 1-2\n');
      assert.equal(readFileSync(join(cwd, 'changelog.md'), 'utf8'), 'v1.1 released\r\n');
      return reply(emit, '我负责：核验预合并结果。\n全部文件无冲突且完整。\n验收：通过');
    }
    reply(emit, '完成');
  });

  const lead = f.companion('lead', 'Neon'), w1 = f.companion('w1', 'Sol'), rev = f.companion('rev', 'Astra');
  // Simulate Windows core.autocrlf=true where live disk has CRLF while git blob has LF and status is clean
  gitSync(f.repoDir, ['config', 'core.autocrlf', 'true']);
  writeFileSync(join(f.repoDir, 'README.md'), '# Demo\r\n');
  await f.mount('builtin_swarm', { coordinator: lead, worker_1: w1, verifier: rev });
  const { card } = await f.finish(await f.run('同文件冲突化解与多实例续合'));

  assert.equal(card.status, 'passed', JSON.stringify(card.notes));
  assert.equal(readFileSync(join(f.repoDir, 'README.md'), 'utf8'), '# Demo\nLine from 1-1\nLine from 1-2\n');
  assert.equal(readFileSync(join(f.repoDir, 'changelog.md'), 'utf8'), 'v1.1 released\r\n');
});

test('verifier fail triggers multi-wave repair and syncs sibling files into reused worker worktree without data loss (P0-2)', async t => {
  let verifyRound = 0;
  let w11Wave = 0;

  const f = createFixture(t, async ({ goalObjective, cwd, emit }) => {
    if (goalObjective.includes('位置是「协调员」')) {
      if (goalObjective.includes('## 验收打回修补')) {
        return reply(emit, '我负责：派发二波修补。\n@行动席 1-1 请把 a.js 的值修成 42。');
      }
      if (goalObjective.includes('## 派工或直接收口')) {
        return reply(emit, '我负责：首波派工。\n@行动席 1-1 编写 a.js\n@行动席 1-2 编写 b.js');
      }
      return reply(emit, '我负责：二波验收通过后收口。');
    }

    if (goalObjective.includes('位置是「行动席 1-1」')) {
      w11Wave++;
      if (w11Wave === 1) {
        writeFileSync(join(cwd, 'a.js'), 'export const a = 0; // buggy\n');
        return reply(emit, '我负责：完成初版 a.js。');
      }
      // P0-2 critical assertion: Wave 2 reused worktree MUST have sibling b.js from Wave 1 pre-merge!
      assert.equal(existsSync(join(cwd, 'b.js')), true, 'reused worker worktree synced sibling b.js');
      assert.equal(readFileSync(join(cwd, 'b.js'), 'utf8'), 'export const b = 100;\r\n');
      assert.match(goalObjective, /已自动同步至上一波次预合并后的最新基线/);
      writeFileSync(join(cwd, 'a.js'), 'export const a = 42;\n');
      return reply(emit, '我负责：修复 a.js 为 42。');
    }

    if (goalObjective.includes('位置是「行动席 1-2」')) {
      writeFileSync(join(cwd, 'b.js'), 'export const b = 100;\n');
      return reply(emit, '我负责：完成 b.js。');
    }

    if (goalObjective.includes('位置是「独立验收」')) {
      verifyRound++;
      assert.equal(readFileSync(join(cwd, 'b.js'), 'utf8'), 'export const b = 100;\r\n');
      const aContent = readFileSync(join(cwd, 'a.js'), 'utf8');
      if (verifyRound === 1) {
        assert.match(aContent, /buggy/);
        return reply(emit, '我负责：首轮核验。\na.js 数值错误。\n验收：不通过——a.js 需为 42');
      }
      assert.equal(aContent, 'export const a = 42;\r\n');
      return reply(emit, '我负责：二轮核验。\na.js 与 b.js 均正确。\n验收：通过');
    }
    reply(emit, '完成');
  });

  const lead = f.companion('lead', 'Neon'), w1 = f.companion('w1', 'Sol'), rev = f.companion('rev', 'Astra');
  // Simulate Windows core.autocrlf=true where live disk has CRLF while git blob has LF and status is clean
  gitSync(f.repoDir, ['config', 'core.autocrlf', 'true']);
  writeFileSync(join(f.repoDir, 'README.md'), '# Demo\r\n');
  await f.mount('builtin_swarm', { coordinator: lead, worker_1: w1, verifier: rev });
  const { card } = await f.finish(await f.run('测试验收打回跨波次不丢兄弟文件'));

  assert.equal(card.status, 'passed', JSON.stringify(card.notes));
  assert.equal(verifyRound, 2);
  assert.equal(readFileSync(join(f.repoDir, 'a.js'), 'utf8'), 'export const a = 42;\r\n');
  assert.equal(readFileSync(join(f.repoDir, 'b.js'), 'utf8'), 'export const b = 100;\r\n');
});

test('unresolvable conflicts and user mid-run edits (including newly added same-name file) preserve snapshot and never overwrite live files', async t => {
  // Part A: Unresolved conflict markers left by coordinator
  const f1 = createFixture(t, async ({ prompt, cwd, emit }) => {
    if (prompt.includes('位置是「协调员」')) {
      if (prompt.includes('预合并冲突化解')) {
        // Leave conflict markers unresolved!
        return reply(emit, '我负责：尝试解冲突但无法确定保留哪版。');
      }
      return reply(emit, '我负责：派发。\n@行动席 1-1 改 README\n@行动席 1-2 改 README');
    }
    if (prompt.includes('位置是「行动席 1-1」')) {
      writeFileSync(join(cwd, 'README.md'), 'version-alpha\n');
      return reply(emit, '我负责：alpha。');
    }
    writeFileSync(join(cwd, 'README.md'), 'version-beta\n');
    return reply(emit, '我负责：beta。');
  });

  mkdirSync(join(f1.repoDir, 'node_modules/pkg'), { recursive: true });
  writeFileSync(join(f1.repoDir, 'node_modules/pkg/index.js'), 'keep');
  await f1.mount('builtin_swarm', { coordinator: f1.companion('l'), worker_1: f1.companion('w') });
  const run1 = await f1.run('测试无法消解冲突保护');
  const res1 = await f1.finish(run1);
  assert.equal(res1.card.status, 'failed');
  assert.equal(readFileSync(join(f1.repoDir, 'README.md'), 'utf8'), '# Demo\n');
  const preserved1 = join(f1.dataDir, 'swarm-preserved', run1.data.run);
  assert.equal(existsSync(join(preserved1, 'README.md')), true);
  assert.equal(existsSync(join(preserved1, '.git')), false);
  assert.equal(existsSync(join(preserved1, 'node_modules')), false);

  // Part B: User mid-run creates a file with the same path as a swarm-added file ('A' conflict)
  const f2 = createFixture(t, async ({ prompt, cwd, emit }) => {
    if (prompt.includes('位置是「协调员」')) {
      if (!prompt.includes('公共留言板最新动态')) {
        return reply(emit, '我负责：派发。\n@行动席 1-1 修改 README 并新增 conflict-new.txt');
      }
      return reply(emit, '我负责：收口。');
    }
    writeFileSync(join(cwd, 'README.md'), '# Updated by swarm\n');
    writeFileSync(join(cwd, 'conflict-new.txt'), 'created-by-swarm\n');
    // Simulate user creating conflict-new.txt in live repo while swarm is running!
    writeFileSync(join(f2.repoDir, 'conflict-new.txt'), 'created-by-user-mid-run\n');
    return reply(emit, '我负责：完成改动。');
  });

  await f2.mount('builtin_swarm', { coordinator: f2.companion('l2'), worker_1: f2.companion('w2') });
  const run2 = await f2.run('测试用户中途新增同名文件保护');
  const res2 = await f2.finish(run2);
  assert.equal(res2.card.status, 'failed');
  assert.match(res2.card.failureReason, /conflict-new\.txt/);
  // Atomic pre-check: NEITHER conflict-new.txt NOR README.md in live repo may be overwritten!
  assert.equal(readFileSync(join(f2.repoDir, 'conflict-new.txt'), 'utf8'), 'created-by-user-mid-run\n');
  assert.equal(readFileSync(join(f2.repoDir, 'README.md'), 'utf8'), '# Demo\n');
  const preserved2 = join(f2.dataDir, 'swarm-preserved', run2.data.run);
  assert.equal(readFileSync(join(preserved2, 'conflict-new.txt'), 'utf8'), 'created-by-swarm\n');
});

test('mutual @ ping-pong respects workerCallBudget and reserves guaranteed calls for verifier and coordinator conclusion (P0-6)', async t => {
  let workerTurns = 0;
  let verifierTurns = 0;

  const f = createFixture(t, async ({ prompt, cwd, emit }) => {
    if (prompt.includes('位置是「协调员」')) {
      if (!prompt.includes('公共留言板最新动态')) {
        return reply(emit, '我负责：启动双席讨论。\n@行动席 1-1 开始');
      }
      // Even if coordinator mistakenly includes @行动席 1-1 when budget is 0, engine must conclude!
      return reply(emit, '我负责：预算保底收口。\n已汇总讨论结果。');
    }
    if (prompt.includes('位置是「行动席 1-1」')) {
      workerTurns++;
      writeFileSync(join(cwd, 'ping.txt'), `turn-${workerTurns}\n`);
      return reply(emit, `我负责：第 ${workerTurns} 棒。\n@行动席 2-1 请继续互评！`);
    }
    if (prompt.includes('位置是「行动席 2-1」')) {
      workerTurns++;
      return reply(emit, `我负责：第 ${workerTurns} 棒。\n@行动席 1-1 请再接一轮！`);
    }
    if (prompt.includes('位置是「独立验收」')) {
      verifierTurns++;
      return reply(emit, '我负责：验收。\n验收：通过');
    }
    reply(emit, '完成');
  });

  // maxCalls = 6, 1 verifier => workerCallBudget = 6 - 1 - 1 - 1 = 3
  await f.mount('builtin_swarm', {
    coordinator: f.companion('lead', 'Neon'),
    worker_1: f.companion('w1', 'Sol'),
    worker_2: f.companion('w2', 'Astra'),
    verifier: f.companion('rev', 'Reviewer')
  }, { overrides: { maxCalls: 6 } });

  const { card } = await f.finish(await f.run('测试互 @ 死循环预算保底'));
  assert.equal(card.status, 'passed', JSON.stringify(card.notes));
  assert.equal(workerTurns, 3);
  assert.equal(verifierTurns, 1);
  assert.equal(conclusionStep(card)?.isSwarmConclusion, true);
  assert.match(conclusionStep(card)?.output || '', /预算保底收口/);
  assert.ok(card.notes.some(n => /预算上限/.test(n)));
});

test('non-Git workspace smoothly degrades to serialized write-lock mode and recovers transient worker failure without partial false-positive', async t => {
  const plainDir = mkdtempSync(join(tmpdir(), 'starport-swarm-plain-'));
  t.after(() => rmSync(plainDir, { recursive: true, force: true }));
  writeFileSync(join(plainDir, 'notes.txt'), 'init\n');

  let activeWriters = 0;
  let maxConcurrentWriters = 0;
  let sawQueuedFlag = false;
  let w1Attempts = 0;
  const notices = [];

  let f;
  f = createFixture(t, async ({ goalObjective, cwd, emit }) => {
    if (goalObjective.includes('位置是「协调员」')) {
      if (goalObjective.includes('## 派工或直接收口')) {
        return reply(emit, '我负责：派工。\n@行动席 1-1 写第一条\n@行动席 1-2 写第二条\n@行动席 2-1 只读检查');
      }
      if (w1Attempts === 1) {
        return reply(emit, '我负责：重试失败工位。\n@行动席 1-1 请重试写入第一条');
      }
      return reply(emit, '我负责：非 Git 目录汇总完成。');
    }

    if (goalObjective.includes('位置是「行动席 2-1」')) {
      // Read-only companion does not acquire write lock
      return reply(emit, '我负责：只读调研完成。');
    }

    // Writable workers (worker_1-1 and worker_1-2) must never overlap!
    activeWriters++;
    maxConcurrentWriters = Math.max(maxConcurrentWriters, activeWriters);
    try {
      const runningRun = [...f.workflows.runs.values()][0];
      if (runningRun?.card.details.workflowRun.steps.some(s => s.queued)) sawQueuedFlag = true;
      await new Promise(r => setTimeout(r, 40));
      if (goalObjective.includes('位置是「行动席 1-1」') && ++w1Attempts === 1) {
        throw new Error('模拟首次偶发故障');
      }
      const prev = readFileSync(join(cwd, 'notes.txt'), 'utf8');
      writeFileSync(join(cwd, 'notes.txt'), prev + (goalObjective.includes('位置是「行动席 1-1」') ? 'from-1-1\n' : 'from-1-2\n'));
      return reply(emit, '我负责：写入成功。');
    } finally {
      activeWriters--;
    }
  }, { workspaceDir: plainDir });

  f.workflows.onFinished = notice => notices.push(notice);

  const lead = f.companion('lead', 'Neon', 'codex', 'workspace');
  const writer = f.companion('writer', 'Sol', 'codex', 'workspace');
  const reader = f.companion('reader', 'Reader', 'codex', 'readonly');

  await f.mount('builtin_swarm', { coordinator: lead, worker_1: writer, worker_2: reader }, {
    seatParallel: { worker_1: 2, worker_2: 1 },
    overrides: { maxParallel: 3 }
  });

  const { card } = await f.finish(await f.run('非 Git 排队写锁测试'));
  assert.equal(card.status, 'done');
  assert.equal(maxConcurrentWriters, 1);
  assert.equal(sawQueuedFlag, true);
  assert.ok(card.notes.some(n => /不是 Git 仓库.*排队写锁模式/.test(n)));
  const finalNotes = readFileSync(join(plainDir, 'notes.txt'), 'utf8');
  assert.match(finalNotes, /from-1-1/);
  assert.match(finalNotes, /from-1-2/);
  // Because worker_1-1 succeeded on its latest attempt, persistFinish must report 'done', not 'partial'!
  assert.equal(notices[0]?.status, 'done');
});

test('Workflows.recover() cleans up orphan swarm worktrees and unbinds node_modules junctions without harming live node_modules', async t => {
  const f = createFixture(t, async ({ emit }) => reply(emit, 'ok'));
  mkdirSync(join(f.repoDir, 'node_modules/important-dep'), { recursive: true });
  writeFileSync(join(f.repoDir, 'node_modules/important-dep/index.js'), 'export const keepMe = true;\n');

  // Create a real SwarmWorkspaceManager and leave it uncleaned to simulate a hard process crash
  const orphanRunId = 'r_crashed_swarm';
  const mgr = new SwarmWorkspaceManager({ workflows: f.workflows, chat: f.chat, runId: orphanRunId });
  const initRes = await mgr.init();
  assert.equal(initRes.mode, 'worktree');
  const workerWs = await mgr.ensureWorkerWorkspace('worker_1-1');
  assert.equal(existsSync(join(workerWs.cwd, 'node_modules/important-dep/index.js')), true);
  const orphanRoot = join(f.dataDir, 'swarm-worktrees', orphanRunId);
  assert.equal(existsSync(orphanRoot), true);
  assert.ok(gitSync(f.repoDir, ['worktree', 'list']).includes('wt-worker_1-1'));

  const crashedCard = f.store.message(f.chat.id, 'assistant', null, '', 'running', {
    workflowRun: {
      id: orphanRunId,
      kind: 'collab',
      collabEngine: 'swarm',
      title: '协作「伙伴们！出动！」',
      status: 'running',
      notes: [],
      steps: [{ key: 'worker_1-1:1', companionId: 'w1', status: 'running', queued: true }]
    }
  });

  f.workflows.recover();

  assert.equal(existsSync(orphanRoot), false);
  assert.equal(gitSync(f.repoDir, ['worktree', 'list']).trim().split(/\r?\n/).length, 1);
  assert.equal(readFileSync(join(f.repoDir, 'node_modules/important-dep/index.js'), 'utf8'), 'export const keepMe = true;\n');
  const recovered = f.store.messageById(f.chat.id, crashedCard.id).details.workflowRun;
  assert.equal(recovered.status, 'stopped');
  assert.equal(recovered.steps[0].status, 'stopped');
  assert.equal(recovered.steps[0].queued, undefined);
});

test('single-step stop (stopRun(callId)), desk eviction resetting boardCursor, 3-failure circuit breaker and verify-failed protection', async t => {
  const enteredSlow = Promise.withResolvers();
  let failCount = 0;

  let f;
  f = createFixture(t, async ({ prompt, signal, session, emit }) => {
    if (prompt.includes('位置是「协调员」')) {
      if (!prompt.includes('公共留言板最新动态')) {
        return reply(emit, '我负责：启动两席。\n@行动席 1-1 慢速任务\n@行动席 2-1 故障席位第1次');
      }
      if (failCount === 1) return reply(emit, '我负责：重试故障席。\n@行动席 2-1 故障席位第2次');
      if (failCount === 2) return reply(emit, '我负责：最后重试故障席。\n@行动席 2-1 故障席位第3次');
      return reply(emit, '我负责：故障席已熔断，由协调员兜底完成。');
    }

    if (prompt.includes('位置是「行动席 1-1」')) {
      emit({ type: 'session', id: 'slow-sess', ephemeral: false });
      enteredSlow.resolve();
      if (!signal.aborted) {
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      }
      throw new Error('已手动停止单步');
    }

    if (prompt.includes('位置是「行动席 2-1」')) {
      // Because previous turn failed, desk was evicted so session must be undefined and full board re-injected!
      assert.equal(session, undefined);
      failCount++;
      throw new Error(`行动席 2 持续故障 #${failCount}`);
    }

    reply(emit, '完成');
  });

  const lead = f.companion('lead', 'Neon'), w1 = f.companion('w1', 'Sol'), w2 = f.companion('w2', 'Broken');
  await f.mount('builtin_swarm', { coordinator: lead, worker_1: w1, worker_2: w2 });
  const started = await f.run('测试单步停止与 3 次连续失败熔断');
  await enteredSlow.promise;

  // Stop only worker_1-1 via its callId in workflows.collabCalls without stopping the whole run!
  const activeCalls = [...f.workflows.collabCalls.values()];
  const w1Call = activeCalls.find(c => c.callee.instanceId === 'worker:worker_1-1');
  assert.ok(w1Call, 'worker_1-1 registered in collabCalls');
  f.workflows.stopRun(w1Call.id, '单步停止 1-1');

  const { card } = await f.finish(started);
  assert.equal(card.status, 'done');
  assert.equal(f.workflows.collabCalls.size, 0);
  const stoppedStep = card.steps.find(s => s.callId === w1Call.id);
  assert.equal(stoppedStep.status, 'stopped');
  assert.equal(failCount, 3);
  assert.ok(card.notes.some(n => /连续失败 3 次.*熔断停用/.test(n)));

  // Also verify final verify-failed (maxRetries: 0) preserves snapshot and never writes back to live repo
  const fVerify = createFixture(t, async ({ prompt, cwd, emit }) => {
    if (prompt.includes('位置是「协调员」')) {
      return reply(emit, '我负责：派发。\n@行动席 1-1 改文件');
    }
    if (prompt.includes('位置是「行动席 1-1」')) {
      writeFileSync(join(cwd, 'README.md'), '# Unverified change\n');
      return reply(emit, '我负责：改动完毕。');
    }
    return reply(emit, '我负责：验收。\n存在严重回归缺陷。\n验收：不通过——核心测试失败');
  });

  await fVerify.mount('builtin_swarm', {
    coordinator: fVerify.companion('vl'),
    worker_1: fVerify.companion('vw'),
    verifier: fVerify.companion('vr')
  }, { overrides: { maxRetries: 0 } });

  const vStarted = await fVerify.run('测试最终验收不通过保护');
  const vRes = await fVerify.finish(vStarted);
  assert.equal(vRes.card.status, 'verify-failed');
  assert.equal(readFileSync(join(fVerify.repoDir, 'README.md'), 'utf8'), '# Demo\n');
  assert.equal(existsSync(join(fVerify.dataDir, 'swarm-preserved', vStarted.data.run, 'README.md')), true);
});


test('swarm verdict rejects disagreement and ignores code and quotes', () => {
  assert.equal(swarmVerdict('验收：不通过\n附上失败原因。'), 'fail');
  assert.equal(swarmVerdict('验收：通过\n**VERDICT: FAIL**\nReason follows.'), 'unclear');
  assert.equal(swarmVerdict('VERDICT: FAIL\n## 验收：通过\n追记'), 'unclear');
  assert.equal(swarmVerdict('建议写「验收：通过」，但仍未执行测试。'), 'unclear');
  assert.equal(swarmVerdict('``example\nVERDICT: PASS\n``'), 'unclear');
  assert.equal(swarmVerdict(['检查失败。', '```md', '验收：通过', '```', '> VERDICT: PASS', '`验收：通过`'].join('\n')), 'unclear');
  assert.equal(swarmVerdict(['VERDICT: FAIL', '~~~~', '~~~', 'VERDICT: PASS', '~~~~', '> 验收：通过', '验收： `通过`'].join('\n')), 'fail');
});

for (const [repair, maxCalls] of [['worker fails', 10], ['worker produces no changes', 10], ['budget is exhausted', 5], ['conclusion is unclear', 10]]) {
  test('swarm withholds unapproved trees when ' + repair, async t => {
    let calls = 0;
    let repairs = 0;
    let checks = 0;
    const f = createFixture(t, async ({ goalObjective: prompt, cwd, emit }) => {
      calls++;
      if (prompt.includes('位置是「协调员」')) {
        assert.match(prompt, /不要安装、升级或修改依赖目录/);
        if (prompt.includes('## 派工或直接收口')) return reply(emit, '@行动席 1-1 修改文件');
        if (prompt.includes('## 验收打回修补')) return reply(emit, '@行动席 1-1 修补失败项');
        return reply(emit, '收口。');
      }
      if (prompt.includes('位置是「独立验收」')) {
        checks++;
        return reply(emit, repair === 'conclusion is unclear' ? '没法判断。' : '验收：不通过\n回归仍在。');
      }
      if (prompt.includes('修补失败项')) {
        repairs++;
        if (repair === 'worker fails') {
          writeFileSync(join(cwd, 'README.md'), 'failed worker!\n');
          throw new Error('repair failed');
        }
        return reply(emit, '修补完成。');
      }
      writeFileSync(join(cwd, 'README.md'), 'rejected content\n');
      return reply(emit, '初次改动完成。');
    });
    await f.mount('builtin_swarm', { coordinator: f.companion('lead'), worker_1: f.companion('worker'), verifier: f.companion('review') },
      { overrides: { maxCalls } });
    const started = await f.run('验收未通过时保护用户目录');
    const { card } = await f.finish(started);
    assert.equal(card.status, 'verify-failed', JSON.stringify(card.notes));
    assert.ok(calls <= maxCalls);
    assert.equal(checks, 1);
    assert.equal(repairs, repair.startsWith('worker') ? 1 : 0);
    assert.equal(readFileSync(join(f.repoDir, 'README.md'), 'utf8'), '# Demo\n');
    const snapshot = join(f.dataDir, 'swarm-preserved', started.data.run);
    assert.equal(readFileSync(join(snapshot, 'README.md'), 'utf8'), 'rejected content\n');
    assert.ok(card.notes.some(note => note.includes(join(snapshot, 'manifest.json'))));
  });
}

test('swarm merges prior success from an instance but rolls back its failed follow-up', async t => {
  let firstTurns = 0;
  const f = createFixture(t, async ({ goalObjective: prompt, cwd, emit }) => {
    if (prompt.includes('位置是「协调员」')) {
      return reply(emit, prompt.includes('## 派工或直接收口') ? '@行动席 1-1 建立产物' : '收口。');
    }
    if (prompt.includes('位置是「行动席 1-1」')) {
      if (++firstTurns === 1) {
        writeFileSync(join(cwd, 'success.txt'), 'successful worker\n');
        return reply(emit, '@行动席 1-2 下一项');
      }
      writeFileSync(join(cwd, 'success.txt'), 'failed worker!\n');
      writeFileSync(join(cwd, 'failed.txt'), 'failed worker!\n');
      throw new Error('follow-up failed');
    }
    writeFileSync(join(cwd, 'sibling.txt'), 'successful sibling\n');
    return reply(emit, '@行动席 1-1 再试');
  });
  await f.mount('builtin_swarm', { coordinator: f.companion('lead'), worker_1: f.companion('worker') });
  const { card } = await f.finish(await f.run('只合并成功的调用'));
  assert.equal(card.status, 'done', JSON.stringify(card.notes));
  assert.equal(firstTurns, 2);
  assert.equal(readFileSync(join(f.repoDir, 'success.txt'), 'utf8'), 'successful worker\n');
  assert.equal(readFileSync(join(f.repoDir, 'sibling.txt'), 'utf8'), 'successful sibling\n');
  assert.equal(existsSync(join(f.repoDir, 'failed.txt')), false);
});

for (const overrides of [{}, { isolated: true }, { blindReview: true }]) {
  test('swarm board visibility for ' + JSON.stringify(overrides), async t => {
    let verifierPrompt = '';
    const f = createFixture(t, async ({ goalObjective: prompt, emit }) => {
      if (prompt.includes('位置是「协调员」')) {
        return reply(emit, prompt.includes('## 派工或直接收口') ? '@行动席 1-1 审查样例' : '收口。');
      }
      if (prompt.includes('位置是「行动席 1-1」')) return reply(emit, 'Sol.*Unique 完成，通知 @NeonUnique。');
      verifierPrompt = prompt;
      return reply(emit, '验收：通过');
    });
    await f.mount('builtin_swarm', { coordinator: f.companion('lead', 'NeonUnique'), worker_1: f.companion('worker', 'Sol.*Unique'), verifier: f.companion('review') }, { overrides });
    const { card } = await f.finish(await f.run('按策略验收'));
    assert.equal(card.status, 'passed', JSON.stringify(card.notes));
    const board = verifierPrompt.split('## 公共留言板最新动态')[1];
    assert.ok(board);
    if (overrides.isolated || overrides.blindReview) {
      assert.match(board, /匿名发言/);
      assert.doesNotMatch(board, /Sol\.\*Unique|NeonUnique|行动席 1-1|@协调员/);
    } else {
      assert.match(board, /行动席 1-1（Sol\.\*Unique）/);
      assert.match(board, /@NeonUnique/);
    }
  });
}
test('shared non-Git write lock settles whole-card stop before the holder releases', { timeout: 5000 }, async t => {
  const path = mkdtempSync(join(tmpdir(), 'starport-swarm-shared-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const secondQueued = Promise.withResolvers();
  let secondCalls = 0;
  const first = createFixture(t, async ({ emit }) => {
    entered.resolve();
    await release.promise;
    reply(emit, '第一张卡结束。');
  }, { workspaceDir: path });
  const alias = join(first.rootTmp, 'alias');
  (await import('node:fs')).symlinkSync(path, alias, 'junction');
  const second = createFixture(t, async ({ emit }) => {
    secondCalls++;
    reply(emit, '第二张卡结束。');
  }, { workspaceDir: alias });
  const changed = second.workflows.stepChanged;
  second.workflows.stepChanged = function(run) {
    if (run.card.details.workflowRun.steps.some(step => step.queued)) secondQueued.resolve();
    return changed.call(this, run);
  };
  for (const f of [first, second]) {
    await f.mount('builtin_swarm', { coordinator: f.companion('lead'), worker_1: f.companion('worker') });
  }
  const one = await first.run('拿到跨卡写锁');
  await entered.promise;
  const two = await second.run('排队时整卡停止');
  try {
    await Promise.race([secondQueued.promise, second.workflows.runs.get(two.data.run).promise]);
    assert.equal(secondCalls, 0);
    second.workflows.stopRun(two.data.run);
    assert.equal((await second.finish(two)).card.status, 'stopped');
  } finally {
    release.resolve();
  }
  await first.finish(one);
  assert.equal(secondCalls, 0);
  assert.equal((await second.finish(two)).card.status, 'stopped');
});

test('whole-card stop during worker workspace initialization prevents a provider call', async t => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const ensure = SwarmWorkspaceManager.prototype.ensureWorkerWorkspace;
  t.mock.method(SwarmWorkspaceManager.prototype, 'ensureWorkerWorkspace', async function(...args) {
    const workspace = await ensure.apply(this, args);
    entered.resolve();
    await release.promise;
    return workspace;
  });
  let calls = 0;
  const f = createFixture(t, async ({ emit }) => {
    calls++;
    reply(emit, '@行动席 1-1 测试整卡停止');
  });
  await f.mount('builtin_swarm', { coordinator: f.companion('lead'), worker_1: f.companion('worker') });
  const started = await f.run('等待工位初始化');
  await entered.promise;
  f.workflows.stopRun(started.data.run);
  release.resolve();
  assert.equal((await f.finish(started)).card.status, 'stopped');
  assert.equal(calls, 1);
  assert.equal(existsSync(join(f.dataDir, 'swarm-worktrees', started.data.run)), false);
  assert.equal(existsSync(join(f.dataDir, 'swarm-preserved', started.data.run, 'manifest.json')), true);
});

test('worker board cursor includes posts received while waiting for the write lock', async t => {
  const path = mkdtempSync(join(tmpdir(), 'starport-swarm-mailbox-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const queued = Promise.withResolvers();
  const prompts = [];
  let f;
  f = createFixture(t, async ({ goalObjective: prompt, emit }) => {
    if (prompt.includes('位置是「协调员」')) {
      return reply(emit, prompt.includes('## 派工或直接收口')
        ? '@行动席 1-1 持有写锁\n@行动席 1-2 等待写锁\n@行动席 2-1 只读检查' : '收口。');
    }
    if (prompt.includes('位置是「行动席 1-1」')) {
      const board = [...f.workflows.runs.values()][0].card.details.workflowRun.swarmBoard;
      for (let i = 0; i < 100 && !board.some(entry => entry.excerpt === 'unique-board-marker'); i++) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.ok(board.some(entry => entry.excerpt === 'unique-board-marker'));
      return reply(emit, '已释放写锁。');
    }
    if (prompt.includes('位置是「行动席 1-2」')) {
      prompts.push(prompt);
      return reply(emit, prompts.length === 1 ? '@行动席 2-1 再安排一次' : '已完成。');
    }
    if (prompt.includes('再安排一次')) return reply(emit, '@行动席 1-2 再检查一次');
    await queued.promise;
    return reply(emit, 'unique-board-marker');
  }, { workspaceDir: path });
  const changed = f.workflows.stepChanged;
  f.workflows.stepChanged = function(run) {
    const card = run.card.details.workflowRun;
    if (card.steps.some(step => step.instanceLabel === '行动席 1-2' && step.queued)) queued.resolve();
    return changed.call(this, run);
  };
  await f.mount('builtin_swarm', { coordinator: f.companion('lead'), worker_1: f.companion('writer'),
    worker_2: f.companion('reader', 'Reader', 'codex', 'readonly') });
  const { card } = await f.finish(await f.run('等待写锁时接收留言'));
  assert.equal(card.status, 'done');
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /unique-board-marker/);
  assert.doesNotMatch(prompts[1], /unique-board-marker/);
});

test('fatal workspace initialization drains a live sibling before temporary cleanup', async t => {
  const entered = Promise.withResolvers();
  let workerFinished = false;
  let cleanupAfterFinish = false;
  const ensure = SwarmWorkspaceManager.prototype.ensureWorkerWorkspace;
  const cleanup = SwarmWorkspaceManager.prototype.cleanup;
  t.mock.method(SwarmWorkspaceManager.prototype, 'ensureWorkerWorkspace', async function(instanceId, options) {
    if (instanceId === 'worker:worker_1-2') {
      await entered.promise;
      throw new Error('workspace initialization failed');
    }
    return ensure.call(this, instanceId, options);
  });
  t.mock.method(SwarmWorkspaceManager.prototype, 'cleanup', async function() {
    cleanupAfterFinish = workerFinished;
    return cleanup.call(this);
  });
  const f = createFixture(t, async ({ goalObjective: prompt, signal, emit }) => {
    if (prompt.includes('位置是「协调员」')) return reply(emit, '@行动席 1-1 等待\n@行动席 1-2 初始化失败');
    entered.resolve();
    try {
      if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      await new Promise(resolve => setTimeout(resolve, 10));
      throw new Error('stopped');
    } finally {
      workerFinished = true;
    }
  });
  await f.mount('builtin_swarm', { coordinator: f.companion('lead'), worker_1: f.companion('worker') });
  const { card } = await f.finish(await f.run('初始化异常时先停止并等待其他工位'));
  assert.equal(card.status, 'failed', JSON.stringify(card.notes));
  assert.equal(cleanupAfterFinish, true);
  assert.equal(f.workflows.collabCalls.size, 0);
});

test('swarm reports failed restores and points to backups when snapshot creation also fails', async t => {
  for (const [preservationError, rollbackFailures] of [
    [undefined, ['src/changed.mjs', 'notes.md']],
    ['snapshot directory is unavailable', ['src/changed.mjs', 'notes.md']],
    ['snapshot directory is unavailable', []]
  ]) {
    const f = createFixture(t, async ({ goalObjective, cwd, emit }) => {
      if (goalObjective.includes('## 派工或直接收口')) {
        return reply(emit, '我负责：派工。\n@行动席 1-1 修改 README');
      }
      if (goalObjective.includes('位置是「行动席 1-1」')) {
        writeFileSync(join(cwd, 'README.md'), '# Swarm proposal\n');
      }
      return reply(emit, '我负责：完成。');
    });
    const preservedDir = join(f.rootTmp, preservationError ? 'raw-worktrees' : 'snapshot');
    const mock = t.mock.method(SwarmWorkspaceManager.prototype, 'writeBackToLive', async () => ({
      ok: false, written: 0, preservedDir, preservationError,
      rollbackFailures, userConflicts: rollbackFailures.length ? ['other.md'] : [], outOfScope: []
    }));
    try {
      await f.mount('builtin_swarm', { coordinator: f.companion('lead'), worker_1: f.companion('worker') });
      const { card } = await f.finish(await f.run('测试恢复失败'));
      assert.equal(card.status, 'failed');
      if (rollbackFailures.length) {
        assert.match(card.failureReason, /恢复失败的路径：src\/changed\.mjs, notes\.md。请手动检查并恢复/);
      } else {
        assert.equal(card.failureReason, '写回未完成，请查看保留的临时工位。');
      }
      const notices = card.swarmBoard.filter(entry => entry.kind === 'system').map(entry => entry.text);
      assert.doesNotMatch(notices.join('\n'), /未覆盖任何文件/);
      if (preservationError) {
        assert.ok(notices.includes('快照生成失败，已保留临时工位。'));
        assert.ok(notices.includes(rollbackFailures.length
          ? '原文件备份目录：' + join(preservedDir, 'writeback-*')
          : '临时工位保留位置：' + preservedDir));
        assert.doesNotMatch(notices.join('\n'), /manifest\.json/);
      } else {
        assert.ok(notices.includes('原文件备份索引见快照清单的 rollbackBackups：' + join(preservedDir, 'manifest.json')));
      }
    } finally {
      mock.mock.restore();
    }
  }
});


test('a Git operation in progress forces every swarm seat into read-only mode', async t => {
  const calls = [];
  const originalInit = SwarmWorkspaceManager.prototype.init;
  t.mock.method(SwarmWorkspaceManager.prototype, 'init', async function() {
    return { ...await originalInit.call(this), skippedUntracked: ['untracked.txt'] };
  });
  const f = createFixture(t, async ({ goalObjective, options, runtime, emit }) => {
    assert.equal(runtime.externalTools, undefined);
    assert.notEqual(options.worktree, true);
    assert.match(goalObjective, /当前工作目录仅供查阅/);
    calls.push({ sandbox: options.sandbox, mode: options.permissionMode });
    if (goalObjective.includes('## 派工或直接收口')) return reply(emit, '@行动席 1-1 只读检查');
    if (goalObjective.includes('位置是「独立验收」')) return reply(emit, 'VERDICT: PASS');
    return reply(emit, '检查完成。');
  });
  f.runner.registry = { ...registry, resolve: () => ({ ...registry.resolve(), externalTools: { terminal: true } }) };
  f.runner.preferences.remember('claude', { worktree: true, permissionMode: 'bypassPermissions' });
  writeFileSync(join(f.repoDir, '.git', 'MERGE_HEAD'), gitSync(f.repoDir, ['rev-parse', 'HEAD']));
  await f.mount('builtin_swarm', {
    coordinator: f.companion('lead', 'Lead', 'codex', 'full'),
    worker_1: f.companion('worker', 'Worker', 'claude', 'full'),
    verifier: f.companion('review', 'Review', 'codex', 'full')
  });
  const { card } = await f.finish(await f.run('检查仓库'));
  assert.equal(card.status, 'passed', explainFailure(card));
  assert.deepEqual(calls.map(call => call.mode), ['ask', 'plan', 'ask', 'ask']);
  assert.equal(calls.filter(call => call.sandbox === 'read-only').length, 3);
  assert.match(card.swarmBoard[0].text, /只读方式运行/);
  assert.match(card.notes.join('\n'), /请先完成当前操作[\s\S]*untracked\.txt[\s\S]*未写入工作区文件/);
  assert.equal(readFileSync(join(f.repoDir, 'README.md'), 'utf8'), '# Demo\n');
});

for (const [actor, expected] of [
  ['worker side effect before verification', '验收前集结区已被修改'],
  ['verifier', '验收期间集结区被修改'],
  ['coordinator after verification', '收口后集结区被修改']
]) {
  test('staging integrity withholds write-back after edits by ' + actor, async t => {
    let verifierCalls = 0;
    let proposals = 0;
    if (actor.startsWith('worker side')) {
      const preMergeWave = SwarmWorkspaceManager.prototype.preMergeWave;
      t.mock.method(SwarmWorkspaceManager.prototype, 'preMergeWave', async function(...args) {
        const result = await preMergeWave.apply(this, args);
        writeFileSync(join(this.stagingWorkspace().cwd, 'README.md'), '# Unverified edit\n');
        return result;
      });
    }
    const f = createFixture(t, async ({ goalObjective, cwd, emit }) => {
      if (goalObjective.includes('## 派工或直接收口')) {
        return reply(emit, '@行动席 1-1 准备交付');
      }
      if (goalObjective.includes('位置是「行动席 1-1」')) {
        proposals++;
        writeFileSync(join(cwd, 'README.md'), '# Proposal\n');
        return reply(emit, '交付候选完成。');
      }
      if (goalObjective.includes('位置是「独立验收」')) {
        verifierCalls++;
        assert.match(goalObjective, /不要修改工作区文件。测试若需生成临时产物，请放到系统临时目录/);
        if (actor === 'verifier') writeFileSync(join(cwd, 'README.md'), '# Unverified edit\n');
        return reply(emit, '验收：通过');
      }
      if (actor === 'coordinator after verification') {
        writeFileSync(join(cwd, 'README.md'), '# Unverified edit\n');
        return reply(emit, '@行动席 1-1 尝试再派工');
      }
      throw new Error('Unexpected coordinator follow-up');
    });
    await f.mount('builtin_swarm', {
      coordinator: f.companion('lead'), worker_1: f.companion('worker'), verifier: f.companion('review')
    });
    const started = await f.run('验收交付');
    const { card } = await f.finish(started);
    assert.equal(card.status, 'verify-failed', explainFailure(card));
    assert.equal(card.failureReason, expected + '：README.md。');
    assert.equal(proposals, 1);
    assert.equal(verifierCalls, actor.startsWith('worker side') ? 0 : 1);
    if (actor === 'verifier') assert.equal(card.steps.find(step => step.verify).verdict, 'unclear');
    assert.equal(readFileSync(join(f.repoDir, 'README.md'), 'utf8'), '# Demo\n');
    assert.equal(readFileSync(join(f.dataDir, 'swarm-preserved', started.data.run, 'README.md'), 'utf8'), '# Unverified edit\n');
  });
}

test('rejected verification retains raw worktrees across recovery when snapshot creation fails', async t => {
  t.mock.method(SwarmWorkspaceManager.prototype, 'preserveSnapshot', async () => {
    throw new Error('Snapshot directory blocked');
  });
  const f = createFixture(t, async ({ goalObjective, cwd, emit }) => {
    if (goalObjective.includes('## 派工或直接收口')) return reply(emit, '@行动席 1-1 准备交付');
    if (goalObjective.includes('位置是「行动席 1-1」')) {
      writeFileSync(join(cwd, 'README.md'), '# Proposal\n');
      return reply(emit, '已完成。');
    }
    if (goalObjective.includes('位置是「独立验收」')) return reply(emit, '验收：不通过');
    return reply(emit, '保留现场。');
  });
  await f.mount('builtin_swarm', {
    coordinator: f.companion('lead'), worker_1: f.companion('worker'), verifier: f.companion('review')
  }, { overrides: { maxRetries: 0 } });
  const started = await f.run('验收失败保留工位');
  const { card } = await f.finish(started);
  const dir = join(f.dataDir, 'swarm-worktrees', started.data.run);
  assert.equal(card.status, 'verify-failed', explainFailure(card));
  assert.ok(card.notes.includes('临时工位保留位置：' + dir));
  f.workflows.recover();
  assert.equal(readFileSync(join(dir, 'staging', 'README.md'), 'utf8'), '# Proposal\n');
  assert.equal(readFileSync(join(f.repoDir, 'README.md'), 'utf8'), '# Demo\n');
});

test('a stop received during write-back waits for the commit and reports the actual written count', { timeout: 15000 }, async t => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const writeBackToLive = SwarmWorkspaceManager.prototype.writeBackToLive;
  t.mock.method(SwarmWorkspaceManager.prototype, 'writeBackToLive', async function() {
    entered.resolve();
    await release.promise;
    return writeBackToLive.call(this);
  });
  const f = createFixture(t, async ({ goalObjective, cwd, emit }) => {
    if (goalObjective.includes('## 派工或直接收口')) return reply(emit, '@行动席 1-1 修改文件');
    if (goalObjective.includes('位置是「行动席 1-1」')) writeFileSync(join(cwd, 'README.md'), '# Written\n');
    return reply(emit, '完成。');
  });
  await f.mount('builtin_swarm', { coordinator: f.companion('lead'), worker_1: f.companion('worker') });
  const started = await f.run('停止时写回状态正确');
  try {
    await entered.promise;
    f.workflows.stopRun(started.data.run);
    assert.equal(f.workflows.runs.get(started.data.run).stopped, false);
    assert.equal(readFileSync(join(f.repoDir, 'README.md'), 'utf8'), '# Demo\n');
  } finally { release.resolve(); }
  const { card } = await f.finish(started);
  assert.equal(card.status, 'stopped', explainFailure(card));
  assert.match(card.notes.at(-1), /已写回 1 处文件变更/);
  assert.ok(card.swarmBoard.some(entry => /已安全同步 1 处文件变更/.test(entry.text || '')));
  assert.equal(readFileSync(join(f.repoDir, 'README.md'), 'utf8'), '# Written\n');
});

test('stopping a queued worker frees its call before the holder releases and allows the next run to write', { timeout: 8000 }, async t => {
  const queued = Promise.withResolvers();
  const settled = Promise.withResolvers();
  const hold = Promise.withResolvers();
  let waitingWorkerRuns = 0;
  const dir = mkdtempSync(join(tmpdir(), 'starport-swarm-queue-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const f = createFixture(t, async ({ goalObjective, emit }) => {
    if (goalObjective.includes('位置是「行动席 1-2」')) waitingWorkerRuns++;
    if (goalObjective.includes('位置是「行动席 1-1」')) await hold.promise;
    if (goalObjective.includes('## 派工或直接收口') && goalObjective.includes('并行执行')) {
      return reply(emit, '@行动席 1-1 持锁\n@行动席 1-2 排队');
    }
    return reply(emit, '完成。');
  }, { workspaceDir: dir });
  const changed = f.workflows.stepChanged;
  f.workflows.stepChanged = function(run) {
    const step = run.card.details.workflowRun.steps.find(step => step.instanceLabel === '行动席 1-2');
    if (step?.queued) queued.resolve(step.callId);
    if (step?.ended) settled.resolve(step);
    return changed.call(this, run);
  };
  await f.mount('builtin_swarm', { coordinator: f.companion('lead'), worker_1: f.companion('worker') });
  const started = await f.run('并行执行');
  try {
    const id = await queued.promise;
    f.workflows.stopRun(id);
    const step = await settled.promise;
    assert.equal(step.status, 'stopped');
    assert.equal(f.workflows.collabCalls.has(id), false);
    assert.equal(waitingWorkerRuns, 0);
  } finally { hold.resolve(); }
  await f.finish(started);
  assert.equal((await f.finish(await f.run('后续任务'))).card.status, 'done');
});

for (const [maxCalls, verifies] of [[2, true], [3, true], [2, false]]) {
  test('insufficient dispatch budget needs attention at ' + maxCalls + ' calls, verifies=' + verifies, async t => {
    let calls = 0;
    const f = createFixture(t, async ({ emit }) => { calls++; reply(emit, '不应启动'); });
    await f.mount('builtin_swarm', {
      coordinator: f.companion('lead'), worker_1: f.companion('worker'),
      ...(verifies ? { verifier: f.companion('review') } : {})
    }, { overrides: { maxCalls } });
    const { card } = await f.finish(await f.run('检查调用额度'));
    assert.equal(card.status, 'needs-attention', explainFailure(card));
    assert.match(card.failureReason, /剩余调用额度不足以完成派工、验收和收口/);
    assert.equal(card.steps.length, 0);
    assert.equal(calls, 0);
  });
}

test('restart reports preserved incomplete write-back in the matching swarm card and logs', async t => {
  const f = createFixture(t, async ({ emit }) => reply(emit, '无需派工。'));
  await f.mount('builtin_swarm', { coordinator: f.companion('lead'), worker_1: f.companion('worker') });
  const started = await f.run('验证重启恢复提示');
  await f.finish(started);
  const dir = join(f.dataDir, 'swarm-worktrees', started.data.run);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'writeback-in-progress'), started.data.run);
  const log = t.mock.method(console, 'warn', () => {});
  f.workflows.recover();
  const { card } = await f.finish(started);
  const preserveRoot = join(f.dataDir, 'swarm-preserved');
  const matched = (await import('node:fs')).readdirSync(preserveRoot).find(name => name.startsWith(started.data.run + '-'));
  assert.ok(matched);
  const preserved = join(preserveRoot, matched);
  const note = '星港重启时发现未完成的写回，请手动检查保留目录：' + preserved;
  assert.ok(card.notes.includes(note), explainFailure(card));
  assert.equal(card.swarmBoard.at(-1).text, note);
  assert.ok(log.mock.calls.some(call => call.arguments.includes(note)));
  assert.equal(existsSync(join(preserved, 'manifest.json')), true);
});


for (const [scenario, hasVerifier, hasSecondWorker] of [
  ['only worker skipped, no verifier', false, false],
  ['only worker skipped, with verifier', true, false],
  ['one worker skipped while the other passes verification', true, true]
]) {
  test('read-only swarm needs attention when ' + scenario, async t => {
    let verifierRuns = 0;
    let successfulWorkers = 0;
    const f = createFixture(t, async ({ goalObjective, emit }) => {
      if (goalObjective.includes('## 派工或直接收口')) {
        const other = hasSecondWorker ? '\n@行动席 2-1 检查文档' : '';
        return reply(emit, '@行动席 1-1 检查代码' + other);
      }
      if (goalObjective.includes('位置是「行动席 2-1」')) {
        successfulWorkers++;
        return reply(emit, '文档检查完成。');
      }
      if (goalObjective.includes('位置是「独立验收」')) {
        verifierRuns++;
        return reply(emit, '验收：通过');
      }
      assert.match(goalObjective, /位置是「协调员」/);
      return reply(emit, '收口。');
    });
    writeFileSync(join(f.repoDir, '.git', 'MERGE_HEAD'), gitSync(f.repoDir, ['rev-parse', 'HEAD']));
    await f.mount('builtin_swarm', {
      coordinator: f.companion('lead'),
      worker_1: f.companion('unsupported', 'Unsupported', 'antigravity', 'full'),
      ...(hasSecondWorker ? { worker_2: f.companion('worker') } : {}),
      ...(hasVerifier ? { verifier: f.companion('review') } : {})
    });
    const { card } = await f.finish(await f.run('需要完成每项只读检查'));
    assert.equal(card.status, 'needs-attention', explainFailure(card));
    assert.match(card.failureReason, /无法保证只读，任务未执行：行动席 1-1/);
    assert.equal(card.steps.find(step => step.instanceLabel === '行动席 1-1').deskChatId, null);
    assert.equal(successfulWorkers, Number(hasSecondWorker));
    assert.equal(verifierRuns, Number(hasSecondWorker));
    if (hasSecondWorker) assert.equal(card.steps.find(step => step.verify).verdict, 'pass');
    assert.equal(readFileSync(join(f.repoDir, 'README.md'), 'utf8'), '# Demo\n');
  });
}

test('running swarm and queued swarm keep their own workers and concurrency', {timeout:20000}, async t=>{
  let release, started;
  const gate=new Promise(resolve=>{release=resolve;});
  const firstTurn=new Promise(resolve=>{started=resolve;});
  const prompts=[];
  const f=createFixture(t,async({prompt,emit})=>{
    if(prompt.includes('位置是「协调员」')){
      prompts.push(prompt);
      if(prompts.length===1){started();await gate;}
      if(!prompt.includes('公共留言板最新动态')){
        const cap=Number(prompt.match(/并发上限 (\d+)/)?.[1]);
        return reply(emit,Array.from({length:Math.min(cap,3)},(_,i)=>'@行动席 1-'+(i+1)+' 完成任务').join('\n'));
      }
      return reply(emit,'确认交付');
    }
    reply(emit,'执行完成');
  });
  const lead=f.companion('lead','Neon'), first=f.companion('first','Sol'), second=f.companion('second','Astra');
  const collabId='builtin_swarm';
  const huge='900719925474099300007';
  const mount=await f.mount(collabId,{coordinator:lead,worker_1:first},{seatParallel:{worker_1:2}});
  const running=await f.run('第一轮');
  try{
    await firstTurn;
    const records=f.workflows.collaborationStore;
    records.updateMount(mount.id,{assignments:{worker_1:second},seatParallel:{worker_1:huge},overrides:{maxParallel:huge}});
    const queued=f.runner.enqueue(f.chat.id,{text:'第二轮',clientId:'swarm-next',collab:{mountId:mount.id}}).queued;
    assert.equal(queued.details.collab.snapshot.seatParallel.worker_1,huge);
    assert.deepEqual(queued.details.collab.snapshot.overrides,{maxParallel:huge});
    records.updateMount(mount.id,{assignments:{worker_1:first},seatParallel:{worker_1:1},overrides:{maxParallel:1}});
  }finally{release();}
  await f.finish(running);
  for(let i=0;i<200&&(f.workflows.runs.size||f.store.queue.list(f.chat.id).some(row=>row.state==='queued'));i++)
    await new Promise(resolve=>setTimeout(resolve,25));
  const cards=f.store.messages(f.chat.id).map(row=>row.details?.workflowRun).filter(card=>card?.kind==='collab');
  assert.deepEqual(cards.map(card=>card.steps.filter(step=>step.companionId!==lead).map(step=>step.companionId)),
    [[first,first],[second,second,second]],JSON.stringify(cards.map(explainFailure)));
  assert.ok(cards.every(card=>card.status==='done'));
});
