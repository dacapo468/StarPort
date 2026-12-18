import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/storage.mjs';
import { Runner } from '../src/runner.mjs';
import { Workflows } from '../src/workflows.mjs';
import { TemplatesManager } from '../src/templates.mjs';
import { WorldRealm, BUILTIN_COMPANION_SPECS } from '../src/plugins/world.mjs';
import { companionData, seatGearData } from '../src/workflows/records.mjs';

const review = { id: 'review', name: '审阅档', provider: 'codex', model: 'astra', effort: 'high' };
const person = { name: 'ChatGPT', provider: 'codex', model: 'sol', effort: 'high', persona: '共享性格', gears: [review] };
const first = { id: 'default', name: '默认档', provider: 'codex', model: 'sol', effort: 'high' };
const firstSeat = { mode: 'preset', gearId: first.id };
const preset = { mode: 'preset', gearId: review.id };
const adhoc = { mode: 'adhoc', model: 'one-off', effort: 'high' };
const invalid = error => error.status === 400;

function seedLegacyGears(store, id, gears) {
  store.db.prepare("UPDATE companions SET data=json_set(json_remove(data,'$.gearVersion'),'$.gears',json(?)) WHERE id=?")
    .run(JSON.stringify(gears), id);
}

function fixture(t, implementation) {
  const workspace = mkdtempSync(join(tmpdir(), 'starport-gear-test-'));
  const store = new Store(':memory:');
  const registry = {
    resolve: () => ({ command: process.execPath, prefixArgs: [] }),
    probe: async () => ({ loggedIn: true, nativeAutoReview: true }),
    models: async () => ({ effort: { choices: [{ value: 'high' }] } }),
    record() {}
  };
  const runner = new Runner(store, registry, () => {}, { codex: implementation, antigravity: implementation });
  const workflows = new Workflows({ store, runner, dataDir: workspace, registry });
  const room = store.group('档位验收');
  const chat = store.newChat({ group_id: room.id, workspace });
  const partner = workflows.createCompanion(person);
  const lead = workflows.createCompanion({ name: '指挥', model: 'lead' });
  const mounts = workflows.collaborationStore;
  const mount = seatGears => mounts.saveMount(chat.id, { collabId: 'builtin_all_hands',
    assignments: { commander: lead.id, builder: partner.id, inspector: partner.id }, seatGears });
  const request = async () => {
    const response = await workflows.handle('POST', `/api/chats/${chat.id}/collab/run`, async () => ({ text: '验证档位' }));
    await workflows.runs.get(response.data.run)?.promise;
    return store.messages(chat.id).map(msg => msg.details?.workflowRun).filter(card =>
      card?.id === response.data.run || card?.collabRunId === response.data.run);
  };
  t.after(async () => {
    await workflows.close();
    await runner.close();
    store.close();
    rmSync(workspace, { recursive: true, force: true });
  });
  return { workflows, mounts, mount, request, room, chat, lead, partner, store, workspace };
}

function workbenchFixture(t, implementation) {
  const context=fixture(t,implementation);
  const {store,workflows,workspace}=context;
  const project=store.workbench.create({name:'档位测试项目'});
  const newChat=(projectId=project.id)=>store.newChat({project_id:projectId,project_bound:1,world_visible:0,workspace});
  const chat=newChat();
  const bind=(companion,gearId,target=chat)=>workflows.bindWorkbenchCompanion(target,{companionId:companion.id,gearId});
  return {...context,project,newChat,chat,bind,runner:workflows.runner};
}

function putLegacyMember(store,table,scope,companion,config) {
  store.db.prepare(`INSERT INTO ${table}(group_id,companion_id,added,member_config) VALUES(?,?,?,?)`)
    .run(scope,companion.id,'2026-01-01',JSON.stringify(config));
}

test('gear records enforce their field boundary, order, unique names and IDs, and size', () => {
  assert.deepEqual(companionData({ name: 'Unconfigured' }).gears, []);
  assert.deepEqual(companionData(person).gears, [first, review]);
  assert.throws(() => companionData({ ...person, gears: [{ ...review, model: '  ' }] }), invalid);
  assert.deepEqual(companionData({ ...person, gearVersion: 2, gears: [] }).gears, []);
  for (const gears of [
    [{ ...review, provider: 'unknown' }], [{ ...review, options: {} }], [{ ...review, access: 'full' }],
    [{ ...review, effort: 'not valid' }], [{ ...review, model: 'claude/sonnet' }],
    [{ ...review, id: 'bad id' }], [{ ...review, name: '字'.repeat(49) }],
    [review, { ...review, name: '不同档' }], [review, { ...review, id: 'new' }],
    Array.from({ length: 7 }, (_, index) => ({ ...review, id: 'a' + index, name: '档' + index }))
  ]) assert.throws(() => companionData({ ...person, gears }), invalid);
  assert.deepEqual(companionData({ provider: 'claude' }, { ...person, gears: [{ ...review, provider: undefined }] }).gears,
    [{ ...first, provider: 'claude' }, review]);
});

test('DeepSeek gear and seat choices require a channel even when the model ID is known', () => {
  const gear = { id: 'ds', name: 'Flash', provider: 'deepseek', model: 'flash', effort: '' };
  const partner = { name: 'DeepSeek', provider: 'deepseek', gearVersion: 2, gears: [gear] };
  const seat = { mode: 'preset', gearId: gear.id };
  const override = { mode: 'adhoc', model: gear.model };
  assert.throws(() => companionData(partner), /请选择模型/);
  assert.throws(() => seatGearData(seat, partner), /请选择模型/);
  assert.throws(() => seatGearData(override, partner), /请选择模型/);
  const legacy = companionData(partner, null, { allowLegacyGears: true });
  assert.deepEqual(companionData({ name: 'Renamed' }, legacy).gears, [gear]);
  for (const service of ['deepseek-account', 'deepseek-official']) {
    const saved = companionData({ gears: [{ ...gear, service }] }, legacy);
    assert.equal(saved.gears[0].service, service);
    assert.deepEqual(seatGearData(seat, saved), seat);
    assert.equal(seatGearData({ ...override, service }, partner).service, service);
  }
});

test('removing the last gear cleans conversation history, seats and portable templates atomically', t => {
  const {workflows, chat, project, bind, partner, lead, store, workspace, mounts}=workbenchFixture(t);
  const templates=new TemplatesManager({store,workflows,dataDir:workspace});
  bind(partner,review.id);
  const mounted=mounts.saveMount(chat.id,{collabId:'builtin_all_hands',
    assignments:{commander:lead.id,builder:partner.id,inspector:partner.id},
    seatGears:{builder:preset,inspector:{mode:'adhoc',provider:'codex',model:'temporary'}}});
  workflows.updateCompanion(partner.id,{worldChatProfileId:review.id});
  const empty=workflows.updateCompanion(partner.id,{gears:[],expectedGears:partner.gears,worldChatProfileId:review.id});
  assert.deepEqual([empty.gearVersion,empty.gears,empty.model,empty.effort,empty.service,empty.worldChatProfileId],
    [2,[],'','','','']);
  for(const scope of [project.id,'default'])
    assert.equal(workflows.lastDirectGearIds(true)[scope]?.[partner.id],undefined);
  assert.deepEqual(workflows.chatGearIds(chat.id),{});
  for(const role of ['builder','inspector'])assert.equal(mounts.mountById(mounted.id).seatGears[role],undefined);
  assert.match(mounts.blockers(mounts.mountById(mounted.id)).join(' '),/请选择模型/);
  assert.throws(()=>workflows.snapshotSpec(partner.id),/请选择模型/);
  const exported=templates.exportCompanionTemplate(partner.id);
  assert.deepEqual([exported.template.gears,exported.template.model],[[],'']);
  const [imported]=templates.importCompanionTemplates(exported).imported;
  assert.deepEqual(imported.gears,[]);
  assert.deepEqual(workflows.updateCompanion(imported.id,{name:'零档位'}).gears,[]);
  workflows.updateCompanion(partner.id,{gears:[review]});
  assert.equal(workflows.workbenchGear(workflows.companion(partner.id),store.chat(chat.id)).id,review.id);
});

test('legacy built-in classification examines stored settings and preserves used identities', t => {
  const {workflows, store, workspace, room}=fixture(t);
  const world=new WorldRealm(store,{rootDir:join(workspace,'world')});
  t.after(()=>world.close());
  const insert=(id,extra={})=>{
    const spec=BUILTIN_COMPANION_SPECS.find(s=>s.id===id);
    const data={builtinKey:id, name:spec.name, provider:spec.provider, access:'workspace', options:{},...extra};
    store.db.prepare('INSERT INTO companions VALUES(?,?,?,?)').run(id,JSON.stringify(data),'before','before');
  };
  insert('default_chatgpt'); insert('default_gemini',{model:'legacy'});
  insert('default_codebuddy',{name:'混元'});
  insert('default_claude');insert('default_deepseek',{gears:[{...review,provider:'deepseek'}]});
  workflows.addMember(room.id,'default_claude');
  world.ensureDefaultCompanions({force:true,avatars:[],portraits:[]});
  assert.deepEqual(workflows.companion('default_codebuddy').gears,[]);
  assert.deepEqual(workflows.companion('default_chatgpt').gears,[]);
  const renamed=workflows.updateCompanion('default_chatgpt',{name:'GPT',provider:'codex'});
  assert.deepEqual(renamed.gears,[]);
  assert.equal(workflows.companion('default_gemini').gears[0].model,'legacy');
  assert.equal(workflows.companion('default_claude').gears.length,1);
  assert.equal(workflows.companion('default_deepseek').gears.length,2);
  world.syncConnectedProviders(['codex']);
  assert.deepEqual(workflows.companion('default_chatgpt').gears,[]);
  assert.equal(world.activateWorkbenchCompanion({provider:'codex',companionId:'default_chatgpt'}),true);
  assert.ok(store.setting('workbench.personalRoster',[]).includes('default_chatgpt'));
  assert.deepEqual(workflows.companion('default_chatgpt').gears,[]);
  workflows.updateCompanion('default_chatgpt',{gears:[]});
  world.syncConnectedProviders([]);world.syncConnectedProviders(['codex']);
  assert.deepEqual(workflows.companion('default_chatgpt').gears,[]);
});

test('old empty gears can only be completed in place and cannot launch a turn', t => {
  const { workflows, mounts, project, chat, store, bind, lead } = workbenchFixture(t);
  const person = workflows.createCompanion({ name: '旧伙伴' });
  const placeholder = { ...first, model: '', effort: '' };
  store.db.prepare("UPDATE companions SET data=json_set(data,'$.gears',json(?)) WHERE id=?")
    .run(JSON.stringify([placeholder]), person.id);
  store.db.prepare('INSERT INTO last_direct_gears VALUES(?,?,?)').run(project.id,person.id,first.id);
  assert.deepEqual(workflows.updateCompanion(person.id,{name:'改名'}).gears,[placeholder]);
  assert.throws(()=>workflows.updateCompanion(person.id,{gears:[{...placeholder,name:'新档名'}]}),/请选择模型/);
  assert.throws(()=>workflows.rememberWorkbenchGear(project.id,person.id,first.id),/请选择模型/);
  assert.throws(()=>workflows.snapshotSpec(person.id,undefined,chat),/请选择模型/);
  assert.throws(()=>workflows.snapshotSpec(person.id,{mode:'adhoc',model:' '},chat),/请选择模型/);
  assert.throws(()=>bind(person,first.id),/请选择模型/);

  const mount=mounts.saveMount(chat.id,{collabId:'builtin_all_hands',
    assignments:{commander:lead.id,builder:person.id,inspector:lead.id}});
  assert.match(mounts.view(mount).blockers.join(' '),/请选择模型/);
  assert.throws(()=>mounts.saveMount(chat.id,{mountId:mount.id,seatGears:{
    builder:{mode:'adhoc',model:''}
  }}),/请选择模型/);

  const completed=workflows.updateCompanion(person.id,{gears:[{...placeholder,model:'chosen-model'}]});
  assert.equal(completed.gears[0].id,first.id);
  assert.equal(workflows.snapshotSpec(person.id,undefined,chat).model,'chosen-model');
  assert.equal(bind(person,first.id).options.codex.model,'chosen-model');
  assert.deepEqual(mounts.view(mount).blockers,[]);
});

test('preset and temporary gears reject known foreign models and support custom IDs', () => {
  for (const [provider, model] of [['claude', 'gpt-6.2-sol'], ['codex', 'claude-sonnet-4-6'], ['claude', 'gemini-3-flash']]) {
    const base = { name: 'Tester', provider };
    assert.throws(() => companionData({ ...base, gears: [{ ...review, provider, model }] }), invalid);
    assert.throws(() => seatGearData({ ...adhoc, model }, base), invalid);
    assert.equal(companionData({ ...base, model }).model, model);
  }
  for (const [provider, model] of [['claude', 'gateway/custom-v2'], ['codex', 'gpt-research-preview'],
    ['antigravity', 'claude-sonnet-4-6'], ['ollama', 'gpt-oss:20b']]) {
    const base = { name: 'Tester', provider };
    assert.equal(companionData({ ...base, gears: [{ ...review, provider, model }] }).gears[0].model, model);
    assert.equal(seatGearData({ ...adhoc, model }, base).model, model);
  }
});

test('a conversation pins a gear, follows edits, and falls back after deletion', t => {
  const {workflows, chat, bind, partner, store}=workbenchFixture(t);
  workflows.updateCompanion(partner.id,{persona:'共享性格',options:{permissionMode:'ask',fastMode:true}});
  const selected=bind(partner,review.id);
  assert.equal(selected.options.codex.model,'astra');
  assert.equal(selected.options.codex.permissionMode,'ask');
  assert.equal(selected.options.codex.fastMode,true);
  workflows.updateCompanion(partner.id,{gears:[first,{...review,model:'astra-next'}]});
  assert.equal(workflows.snapshotSpec(partner.id,undefined,store.chat(chat.id)).model,'astra-next');
  assert.throws(()=>bind(partner,'missing'),error=>error.status===409);
  workflows.updateCompanion(partner.id,{gears:[first]});
  assert.equal(workflows.chatGearIds(chat.id)[partner.id],first.id);
  assert.equal(store.chat(chat.id).options.codex.model,first.model);
  assert.equal(workflows.companion(partner.id).persona,'共享性格');
});

test('mount patches keep other roles, leave the old roster alone and clear stale assignments', t => {
  const { workflows, mount, mounts, room, partner } = fixture(t);
  const old = mount({ inspector: preset, builder: adhoc });
  const patch = raw => mounts.updateMount(old.id, raw);
  assert.deepEqual(workflows.members(room.id),[]);
  assert.deepEqual(patch({ seatGears: { builder: null } }).seatGears, { commander: firstSeat, builder: null, inspector: preset });
  assert.deepEqual(patch({ active: false }).seatGears, { commander: firstSeat, builder: null, inspector: preset });
  for (const invalidGear of [{ mode: 'other' }, { ...adhoc, provider: 'unknown' },
    { ...adhoc, model: 'claude/sonnet' }, { ...adhoc, effort: {} }, { ...preset, gearId: 'missing' }]) {
    assert.throws(() => patch({ seatGears: { inspector: invalidGear } }), invalid);
  }
  assert.throws(() => patch({ seatGears: { bogus: null } }), invalid);
  const replacement = workflows.createCompanion({ name: 'Claude', provider: 'claude', model: 'sonnet' });
  assert.deepEqual(patch({ assignments: { inspector: replacement.id } }).seatGears.inspector, firstSeat);
  patch({ seatGears: { builder: adhoc } });
  workflows.updateCompanion(partner.id, { provider: 'claude' });
  assert.deepEqual(mounts.mountById(old.id).seatGears, { commander: firstSeat, builder: firstSeat, inspector: firstSeat });
});

test('mount PATCH accepts a newly selected gear even when its ID matches the old partner’s preset', async t => {
  const { workflows, mount, partner } = fixture(t);
  const old = mount({ inspector: preset });
  const replacement = workflows.createCompanion({ name: 'Claude', provider: 'claude',
    gears: [{ ...review, provider: 'claude', model: 'claude-sonnet-4-6' }] });
  const patch = async body => (await workflows.handle('PATCH', `/api/collab-mounts/${old.id}`, async () => body)).data;
  const changed = await patch({ assignments: { inspector: replacement.id }, seatGears: { inspector: preset } });
  assert.equal(changed.assignments.inspector, replacement.id);
  assert.deepEqual(changed.seatGears.inspector, preset);
  const cleared = await patch({ assignments: { inspector: partner.id } });
  assert.deepEqual(cleared.seatGears.inspector, firstSeat);
  await assert.rejects(patch({ assignments: { inspector: replacement.id },
    seatGears: { inspector: { ...adhoc, model: 'gpt-6.2-sol' } } }), invalid);
});

test('migrated seats without gears keep historical tuning and use global permissions', async t => {
  const seen = [];
  const f = fixture(t, async ({ options, emit, contextTools }) => {
    if (options.model === 'lead') {
      for (const roleId of ['builder', 'inspector']) {
        const { callId } = await contextTools.call('starport_companion_call', { companion: roleId, task: '核对' });
        assert.equal((await contextTools.call('starport_companion_wait', { callId })).status, 'done');
      }
    } else seen.push([options.model, options.permissionMode]);
    emit({ type: 'final-answer', text: '完成' });
  });
  const mount = f.mount();
  f.workflows.updateCompanion(f.partner.id, { options: { permissionMode: 'full-access' } });
  f.workflows.addMember(f.room.id,f.partner.id);
  f.workflows.setMemberConfig(f.room.id, f.partner.id, {
    provider: 'codex', model: 'room-history', options: { permissionMode: 'auto-review' }
  });
  const runWith = async expected => {
    seen.length = 0;
    assert.equal((await f.request())[0].status, 'done');
    assert.deepEqual(seen, expected);
  };
  const global = ['sol', 'full-access'], historical = ['room-history', 'full-access'];
  await runWith([global, global]);
  const { seatGears, ...legacy } = f.mounts.mountById(mount.id);
  f.mounts.writeMount(legacy);
  assert.equal(f.mounts.mountById(mount.id).seatGears, undefined);
  f.store.setSetting('workbench.companionScopesV2',false);
  f.workflows.migrateProjectCompanionScopes();
  await runWith([historical, historical]);
  f.workflows.setMemberConfig(f.room.id,f.partner.id,{gearId:review.id});
  await runWith([historical, historical]);
  f.mounts.updateMount(mount.id, { seatGears: { builder: null } });
  await runWith([global, historical]);
  f.mounts.updateMount(mount.id, { seatGears: { inspector: preset } });
  await runWith([global, ['astra', 'full-access']]);
  f.workflows.updateCompanion(f.partner.id, { gears: [first] });
  await runWith([global, global]);
});

test('mounted seats bind global options and distinct native sessions when delegated and resumed', async t => {
  const seen = [];
  let updatePreset;
  const f = fixture(t, async ({ options, session, emit, prompt, contextTools }) => {
    if (options.model === 'lead') {
      assert.match(prompt, /ChatGPT（builder）[^\n]*默认档/);
      assert.match(prompt, /ChatGPT（inspector）/);
      await assert.rejects(contextTools.call('starport_companion_call', { companion: 'ChatGPT', task: 'ambiguous' }), /不能调用/);
      updatePreset?.();
      for (const roleId of ['builder', 'inspector', 'builder', 'inspector']) {
        const { callId } = await contextTools.call('starport_companion_call', { companion: roleId, task: '核对 ' + roleId });
        const result = await contextTools.call('starport_companion_wait', { callId });
        assert.equal(result.status, 'done', result.error);
        assert.equal(result.roleId, roleId);
      }
    } else {
      const roleId = prompt.includes('核对 builder') ? 'builder' : 'inspector';
      seen.push({ roleId, model: options.model, effort: options.effort, session, mode: options.permissionMode });
      emit({ type: 'session', id: roleId + '-native', ephemeral: false });
    }
    emit({ type: 'replace', text: '完成' });
    emit({ type: 'final-answer', text: '完成' });
  });
  const mount = f.mount({ inspector: preset });
  f.workflows.updateCompanion(f.partner.id, { options: { permissionMode: 'auto-review' } });
  f.workflows.addMember(f.room.id,f.partner.id);
  f.workflows.setMemberConfig(f.room.id, f.partner.id, { model: 'room-only' });
  updatePreset = () => f.workflows.updateCompanion(f.partner.id, { gears: [first, { ...review, model: 'astra-next' }] });
  const [root, ...calls] = await f.request();
  assert.equal(root.status, 'done', root.steps[0]?.error);
  assert.deepEqual(seen.map(row => [row.roleId, row.model, row.effort, row.session]),
    [['builder', 'sol', 'high', undefined], ['inspector', 'astra', 'high', undefined],
      ['builder', 'sol', 'high', 'builder-native'], ['inspector', 'astra', 'high', 'inspector-native']]);
  assert.deepEqual([...new Set(seen.map(row => row.mode))], ['auto-review']);
  assert.equal(calls.length, 0);
  const [builder, inspector, secondBuild, secondInspection] = root.steps.filter(step => step.callId);
  assert.ok(builder.deskChatId && inspector.deskChatId);
  assert.notEqual(builder.deskChatId, inspector.deskChatId);
  assert.equal(builder.deskChatId, secondBuild.deskChatId);
  assert.equal(inspector.deskChatId, secondInspection.deskChatId);
  assert.deepEqual([builder, inspector, secondBuild, secondInspection].map(step =>
    [step.roleId, step.model, step.gearName, step.provider, step.caller.id, step.caller.name, step.caller.roleId]), [
    ['builder', 'sol', '默认档', 'codex', f.lead.id, '指挥', 'commander'],
    ['inspector', 'astra', '审阅档', 'codex', f.lead.id, '指挥', 'commander'],
    ['builder', 'sol', '默认档', 'codex', f.lead.id, '指挥', 'commander'],
    ['inspector', 'astra', '审阅档', 'codex', f.lead.id, '指挥', 'commander']
  ]);
  const inspect = ([card, ...legacy]) => {
    assert.equal(legacy.length, 0);
    return card.steps.find(step => step.callId && step.roleId === 'inspector');
  };
  updatePreset = null;
  assert.equal(inspect(await f.request()).model, 'astra-next');
  f.workflows.updateCompanion(f.partner.id, { gears: [first] });
  assert.equal(inspect(await f.request()).model, 'sol');
  f.mounts.updateMount(mount.id, { seatGears: { inspector: adhoc } });
  const temporary = inspect(await f.request());
  assert.equal(temporary.model, 'one-off');
  assert.equal(temporary.gearName, '临时切档');
});

test('sidebar lays out an independent fixed portrait group and consumes real bond updates', () => {
  const source = file => readFileSync(new URL('../public/' + file, import.meta.url), 'utf8');
  assert.match(source('index.html'), /id="companion-bottom-group"[^>]*>[\s\S]*id="companion-portrait-stage"[\s\S]*id="companion-pack-bar"/);
  assert.match(source('agents-room.css'), /\.companion-bottom-group\s*\{\s*margin-top: 0;\s*flex: 0 0 auto/);
  assert.match(source('agents-room.css'), /\.companion-portrait-img\s*\{[^}]*width: auto;[^}]*height: var\(--companion-portrait-max, 316px\);[^}]*object-fit: contain/);
  assert.match(source('agents-room.css'), /max-height: var\(--sidebar-list-max, 142px\)/);
  assert.doesNotMatch(source('agents-room.css'), /\.collab-gear-button\.custom\b/);
  assert.match(source('agents-room.css'), /\.collab-gear-button\s*\{[^}]*color:\s*var\(--ink\)/);
  assert.doesNotMatch(source('agents-room.js'), /companion-gear-single/);
  assert.match(source('agents-room.js'), /api\('\/intimacy\/companions\/'/);
  assert.match(source('live.js'), /addEventListener\('intimacy',[^\n]*receiveBond/);
  assert.match(source('workflows.js'), /receiveBond[\s\S]*renderSidebarBond/);
});

test('index declares sidebar and gear assets without manual versions', () => {
  const index = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const asset of [
    'agents-room.css', 'agents-room.js', 'world-chat-settings.js', 'collab-ui.js',
    'room-companions.js', 'ui-kit.js', 'i18n.js', 'workflows.js',
    'app.js', 'app-layout.js', 'app-options.js', 'app-send.js', 'app-start.js', 'queue.js',
    'composer.js', 'permissions.js', 'provider-catalog.js', 'desktop-topbar.js'
  ]) {
    assert.ok(index.includes(`="/${asset}"`), asset);
    assert.ok(!index.includes(`="/${asset}?`), asset);
  }
});

test('collaboration snapshots the assigned companion’s project gear and retains explicit temporary seats', t => {
  const {workflows, mounts, project, chat, newChat, partner, lead}=workbenchFixture(t);
  const claude=workflows.createCompanion({name:'Claude',provider:'claude',gearVersion:2,gears:[
    {id:'cc',name:'opus-cc',provider:'claude',model:'opus'},
    {id:'agy',name:'opus-agy',provider:'antigravity',model:'gemini-3-pro'},
  ]});
  const deepseek=workflows.createCompanion({name:'DeepSeek',provider:'deepseek',model:'deepseek-pro',service:'cloud'});
  workflows.rememberDirectGear(project.id,partner.id,review.id);
  workflows.rememberDirectGear(project.id,claude.id,'agy');
  const temporary={mode:'adhoc',provider:'deepseek',model:'deepseek-flash',effort:'high',service:'ollama'};
  const saved=mounts.saveMount(chat.id,{collabId:'builtin_all_hands',
    assignments:{commander:lead.id,builder:partner.id,scout:claude.id,inspector:deepseek.id},
    seatGears:{inspector:temporary}});
  assert.deepEqual(saved.seatGears,{commander:firstSeat,builder:preset,scout:{mode:'preset',gearId:'agy'},inspector:temporary});
  assert.equal(workflows.snapshotSpec(claude.id,saved.seatGears.scout).provider,'antigravity');
  workflows.rememberDirectGear(project.id,partner.id,first.id);
  let current=mounts.updateMount(saved.id,{active:false});
  assert.deepEqual(current.seatGears,saved.seatGears);
  assert.equal(workflows.snapshotSpec(deepseek.id,current.seatGears.inspector).service,'ollama');
  current=mounts.updateMount(saved.id,{assignments:{inspector:partner.id}});
  assert.deepEqual(current.seatGears.inspector,firstSeat);
  const standalone=mounts.saveMount(newChat(null).id,{collabId:'builtin_erwin_levi',assignments:{erwin:partner.id}});
  assert.deepEqual(standalone.seatGears.erwin,firstSeat);
});

test('explicit gear deletion resets temporary tuning for dependent rooms', t => {
  const { workflows, partner, room } = fixture(t);
  workflows.addMember(room.id, partner.id);
  workflows.setMemberConfig(room.id, partner.id, { gearId: review.id });
  workflows.setMemberConfig(room.id, partner.id, { model: 'local-override' });
  assert.equal(workflows.effectiveCompanion(partner.id, room.id).gearTemporary, true);
  workflows.updateCompanion(partner.id, {
    gears: [first], expectedGears: partner.gears, expectedProvider: partner.provider
  });
  const result = workflows.effectiveCompanion(partner.id, room.id);
  assert.equal(result.gearId, first.id);
  assert.equal(result.gearTemporary, false);
  assert.equal(result.model, partner.model);
});

test('expected gears reject stale PATCH requests and unrelated updates preserve newer presets', async t => {
  const { workflows, partner } = fixture(t);
  assert.equal(workflows.state().companionGears, true);
  const patch = async body => (await workflows.handle('PATCH', '/api/companions/' + partner.id, async () => body)).data;
  const added = { ...review, id: 'new', name: '新档' };
  await patch({ gears: [first, review, added], expectedGears: partner.gears });
  await assert.rejects(patch({ gears: [first], expectedGears: partner.gears }),
    error => error.status === 409 && /其他窗口/.test(error.message));
  assert.deepEqual((await patch({ persona: '改性格' })).gears, [first, review, added]);
  await patch({ gears: [first, review], expectedGears: [first, review, added].map(({ id, ...gear }) => ({ ...gear, id })) });
});

test('deleting a gear clears only its own bindings and reusing its ID cannot restore them', t => {
  const {workflows,bind,chat,newChat,mounts,partner,store}=workbenchFixture(t);
  const other=workflows.createCompanion({...person,name:'另一个伙伴'});
  const second=newChat();
  bind(partner,review.id);
  bind(other,review.id,second);
  const mounted=mounts.saveMount(chat.id,{collabId:'builtin_all_hands',
    assignments:{commander:other.id,builder:partner.id,inspector:partner.id},
    seatGears:{commander:preset,builder:adhoc,inspector:preset}});
  const newFirst={...first,model:'new-default'};
  workflows.updateCompanion(partner.id,{gears:[newFirst]});
  const resolved=()=>mounts.resolvedSeats(mounted.collabId,{chat:store.chat(chat.id)}).seatGears;
  assert.deepEqual(resolved(),{commander:preset,builder:adhoc,inspector:firstSeat});
  assert.equal(workflows.chatGearIds(chat.id)[partner.id],first.id);
  assert.equal(store.chat(chat.id).options.codex.model,'new-default');
  assert.equal(workflows.chatGearIds(second.id)[other.id],review.id);
  workflows.updateCompanion(partner.id,{gears:[newFirst,review]});
  assert.equal(workflows.workbenchGear(workflows.companion(partner.id),store.chat(chat.id)).id,first.id);
  assert.deepEqual(resolved().inspector,firstSeat);
  workflows.updateCompanion(partner.id,{provider:'claude',model:'sonnet'});
  assert.deepEqual(resolved().builder,firstSeat);
});

test('new invitations follow defaults and guarded cleanup preserves a new selection', t => {
  const { workflows, room, partner } = fixture(t);
  workflows.addMember(room.id, partner.id, { snapshot: true });
  const invited = workflows.memberConfig(room.id, partner.id);
  assert.deepEqual([invited.gearId, invited.gearProvider, invited.gearTemporary], [first.id, 'codex', false]);
  workflows.updateCompanion(partner.id, { model: 'new-default' });
  assert.equal(workflows.effectiveCompanion(partner.id, room.id).model, 'new-default');
  workflows.setMemberConfig(room.id, partner.id, { gearId: review.id });
  const skipped = workflows.setMemberConfig(room.id, partner.id, { gearId: null, ifGearId: null });
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.config.gearId, review.id);
  assert.equal(workflows.setMemberConfig(room.id, partner.id, { gearId: review.id, ifGearId: review.id }).config.gearTemporary, false);
});

test('single and bundled companion templates round-trip gear IDs and 48 Unicode code points', t => {
  const { workflows, store, partner, workspace } = fixture(t);
  const templates = new TemplatesManager({ store, workflows, dataDir: workspace });
  const glyph = String.fromCodePoint(0x1F600);
  const gear = { ...review, name: glyph.repeat(48) };
  workflows.updateCompanion(partner.id, { gears: [gear] });
  assert.throws(() => workflows.updateCompanion(partner.id, { gears: [{ ...gear, name: gear.name + glyph }] }), /档位名称最多 48 字/);
  for (const exported of [templates.exportCompanionTemplate(partner.id), templates.exportAllCompanionTemplates({ ids: [partner.id] })]) {
    const imported = templates.importCompanionTemplates(exported).imported[0];
    assert.deepEqual(imported.gears, [gear]);
    assert.deepEqual(workflows.companion(imported.id).gears, [gear]);
  }
});

for(const useProject of [false,true]){
  const scope=useProject?'project':'standalone';
  test(`a selected gear inherits the new provider permissions in a ${scope} conversation`, t=>{
    const {workflows,partner,bind,chat,newChat}=workbenchFixture(t);
    const target=useProject?chat:newChat(null);
    workflows.updateCompanion(partner.id,{access:'full',options:{permissionMode:'full-access'}});
    assert.equal(bind(partner,first.id,target).options.codex.permissionMode,'full-access');
    workflows.updateCompanion(partner.id,{provider:'claude',model:'sonnet',options:{permissionMode:'dontAsk'}});
    const next=bind(partner,first.id,target);
    assert.equal(next.provider,'claude');
    assert.equal(next.options.claude.permissionMode,'dontAsk');
  });
  for(const access of ['readonly','workspace','full']){
    test(`migration keeps the ${scope} permission ceiling for legacy access ${access}`,t=>{
      const {workflows,store,room,project,partner,chat,newChat}=workbenchFixture(t);
      const target=useProject?chat:newChat(null);
      store.db.prepare('UPDATE chats SET group_id=? WHERE id=?').run(room.id,target.id);
      workflows.updateCompanion(partner.id,{access:'full',options:{permissionMode:'full-access'}});
      bindLegacyChat(store,target,partner,{model:first.model,effort:first.effort,sandbox:'danger-full-access'});
      putLegacyMember(store,useProject?'project_members':'room_members',useProject?project.id:room.id,partner,
        {access,provider:'codex',options:{permissionMode:'read-only'}});
      const queued=store.queue.add(target.id,{text:'before upgrade',clientId:'migration',options:{sandbox:'danger-full-access'}});
      store.setSetting('workbench.companionScopesV2',false);
      workflows.migrateProjectCompanionScopes();
      assert.equal(store.chat(target.id).options.codex.sandbox,'read-only');
      assert.equal(store.queue.get(target.id,queued.id).details.options.sandbox,'read-only');
      assert.equal(workflows.companion(partner.id).options.permissionMode,'full-access');
      assert.equal(workflows.chatGearIds(target.id)[partner.id],first.id);
    });
  }
}

function bindLegacyChat(store,chat,companion,options) {
  const key='world.chatCompanions';
  store.setSetting(key,{...store.setting(key,{}),[chat.id]:companion.id});
  store.updateChat(chat.id,{options:{...chat.options,[chat.provider]:options}});
}

test('a stale identity edit preserves a concurrent provider change and new presets, while tuning edits conflict', t => {
  const { workflows, partner } = fixture(t);
  const nextGear = { ...review, provider: 'claude', model: 'claude-sonnet-4-6' };
  const oldTuning = { model: 'sol', effort: 'high', service: '' };
  workflows.updateCompanion(partner.id, { model: 'sol-new' });
  assert.throws(() => workflows.updateCompanion(partner.id, {
    model: 'stale-model', expectedProvider: 'codex', expectedTuning: oldTuning
  }), error => error.status === 409);
  workflows.updateCompanion(partner.id, { provider: 'claude', model: 'claude-sonnet-4-6', gears: [nextGear] });
  const renamed = workflows.updateCompanion(partner.id, { name: '甲改名' });
  assert.equal(renamed.provider, 'claude');
  assert.deepEqual(renamed.gears, [nextGear]);
  for (const change of [{ model: 'old-edit' }, { provider: 'codex' }]) {
    assert.throws(() => workflows.updateCompanion(partner.id, { ...change, expectedProvider: 'codex' }),
      error => error.status === 409);
  }
  assert.deepEqual(workflows.companion(partner.id).gears, [nextGear]);
});

test('a stale gear edit cannot replace newer settings or revive a removed selection', async t=>{
  const {workflows,partner,bind,chat}=workbenchFixture(t);
  const patch=async body=>(await workflows.handle('PATCH','/api/companions/'+partner.id,async()=>body)).data;
  bind(partner,review.id);
  const temporary={...review,model:'new-model'};
  await patch({gears:[first,temporary],expectedGears:partner.gears});
  await assert.rejects(patch({gears:[first],expectedGears:partner.gears}),error=>error.status===409);
  assert.equal(workflows.snapshotSpec(partner.id,undefined,chat).model,'new-model');
  await patch({gears:[first],expectedGears:[first,temporary]});
  assert.throws(()=>bind(partner,review.id),error=>error.status===409);
  assert.equal(workflows.chatGearIds(chat.id)[partner.id],first.id);
});

test('DeepSeek service changes persist in the narrow room patch without copying permissions', t => {
  const { workflows } = fixture(t);
  const deepseek = workflows.createCompanion({ name: 'DeepSeek', provider: 'deepseek', model: 'model-a', service: 'initial' });
  const write = raw => workflows.setMemberConfig('default', deepseek.id, raw);
  const saved = write({ model: 'model-a', effort: 'high', service: 'new-service', expectedConfig: null, ifProvider: 'deepseek' });
  assert.equal(saved.config.service, 'new-service');
  assert.equal(saved.companion.service, 'new-service');
  assert.equal(Object.hasOwn(saved.config, 'options'), false);
  assert.equal(Object.hasOwn(saved.config, 'access'), false);
  assert.equal(workflows.companion(deepseek.id).service, 'initial');
  assert.equal(write({ service: 'stale-service', expectedConfig: null }).skipped, true);
});

test('a stale seat write cannot attach an identically named gear to its new holder', t => {
  const { workflows, mount, mounts, partner } = fixture(t);
  const current = mount();
  const replacement = workflows.createCompanion({ ...person, name: '另一伙伴' });
  mounts.updateMount(current.id, { assignments: { inspector: replacement.id },
    expectedAssignments: { inspector: partner.id } });
  assert.throws(() => mounts.updateMount(current.id, { seatGears: { inspector: preset },
    expectedAssignments: { inspector: partner.id } }), error => error.status === 409);
  const merged = mounts.updateMount(current.id, { assignments: { builder: replacement.id },
    expectedAssignments: { builder: partner.id } });
  assert.equal(merged.assignments.inspector, replacement.id);
  assert.deepEqual(merged.seatGears.inspector, firstSeat);
});

test('renaming and promoting a gear preserves its chat, seat and portable identity',t=>{
  const {workflows,store,partner,workspace,chat,bind,mounts,newChat}=workbenchFixture(t);
  const templates=new TemplatesManager({store,workflows,dataDir:workspace});
  seedLegacyGears(store,partner.id,[review]);
  bind(partner,first.id);
  const mounted=mounts.saveMount(chat.id,{collabId:'builtin_all_hands',assignments:{builder:partner.id}});
  const renamed={...first,name:'碳档'};
  workflows.updateCompanion(partner.id,{gears:[review,renamed]});
  assert.equal(workflows.chatGearIds(chat.id)[partner.id],first.id);
  assert.equal(workflows.snapshotSpec(partner.id,firstSeat,chat).gearName,renamed.name);
  assert.deepEqual(mounts.mountById(mounted.id).seatGears.builder,firstSeat);
  const [imported]=templates.importCompanionTemplates(templates.exportCompanionTemplate(partner.id)).imported;
  assert.deepEqual(imported.gears,[review,renamed]);
  workflows.updateCompanion(partner.id,{gears:[review]});
  assert.equal(workflows.chatGearIds(chat.id)[partner.id],review.id);
  assert.deepEqual(mounts.resolvedSeats(mounted.collabId,{chat:store.chat(chat.id)}).seatGears.builder,preset);
  workflows.updateCompanion(partner.id,{gears:[renamed,review]});
  assert.equal(workflows.workbenchGear(workflows.companion(partner.id),store.chat(chat.id)).id,review.id);
  assert.equal(bind(imported,review.id,newChat()).options.codex.model,review.model);
});

test('companion template import rejects present malformed gears and keeps omitted gears compatible', t => {
  const { workflows, store, partner, workspace } = fixture(t);
  const templates = new TemplatesManager({ store, workflows, dataDir: workspace });
  const exported = templates.exportCompanionTemplate(partner.id);
  const count = workflows.companions().length;
  for (const gears of [{ bad: 1 }, 'review', null]) {
    const invalid = { ...exported, template: { ...exported.template, gears } };
    for (const body of [invalid, { format: 'starport-companion-pack', items: [exported, invalid] }]) {
      assert.throws(() => templates.importCompanionTemplates(body), error => error.status === 400 && /必须为数组/.test(error.message));
      assert.equal(workflows.companions().length, count);
    }
  }
  delete exported.template.gears;
  assert.deepEqual(templates.importCompanionTemplates(exported).imported[0].gears, [first]);
});

test('changing the default channel preserves stored presets, selected chat gears and explicit temporary seats',t=>{
  const {workflows,chat,bind,partner,store,mounts}=workbenchFixture(t);
  seedLegacyGears(store,partner.id,[{...review,provider:undefined}]);
  bind(partner,review.id);
  const fixed={...adhoc,provider:'antigravity',model:'claude-opus-4-6'};
  const mounted=mounts.saveMount(chat.id,{collabId:'builtin_all_hands',
    assignments:{builder:partner.id,inspector:partner.id},seatGears:{builder:fixed,inspector:preset}});
  const next=workflows.updateCompanion(partner.id,{provider:'claude',model:'claude-sonnet-4-6'});
  assert.deepEqual(next.gears,[{...first,provider:'claude',model:'claude-sonnet-4-6'},review]);
  const stored=JSON.parse(store.db.prepare('SELECT data FROM companions WHERE id=?').get(partner.id).data);
  assert.equal(stored.gears[1].provider,'codex');
  assert.equal(workflows.chatGearIds(chat.id)[partner.id],review.id);
  assert.equal(workflows.snapshotSpec(partner.id,undefined,chat).provider,'codex');
  assert.deepEqual(mounts.mountById(mounted.id).seatGears,{builder:fixed,inspector:preset});
  assert.equal(workflows.snapshotSpec(partner.id,fixed).provider,'antigravity');
});

test('cross-channel seats run the same partner with each channel’s own permission fields', async t => {
  const seen = [];
  const f = fixture(t, async ({ options, emit, contextTools }) => {
    if (options.model === 'lead') {
      for (const role of ['builder', 'inspector']) {
        const { callId } = await contextTools.call('starport_companion_call', { companion: role, task: role });
        const result = await contextTools.call('starport_companion_wait', { callId });
        assert.equal(result.status, 'done', result.error);
      }
    } else {
      seen.push([options.model, options.mode, options.permissionMode, options.sandbox]);
    }
    emit({ type: 'final-answer', text: '完成' });
  });
  f.workflows.syncProviderPermissions('antigravity', { mode: 'plan', permissionMode: 'configured', sandbox: false });
  seedLegacyGears(f.store, f.partner.id, [{ ...review, provider: 'antigravity', model: 'claude-opus-4-6' }]);
  f.workflows.updateCompanion(f.partner.id, { options: { permissionMode: 'auto-review' } });
  f.mount({ inspector: preset });
  const [root, ...calls] = await f.request();
  assert.equal(root.status, 'done', root.steps[0]?.error);
  assert.deepEqual(seen, [
    ['sol', 'chat', 'auto-review', 'workspace-write'],
    ['claude-opus-4-6', 'plan', 'configured', false]
  ]);
  assert.equal(calls.length, 0);
  const steps = root.steps.filter(step => step.callId);
  assert.deepEqual(steps.map(step => [step.model, step.provider, step.gearName, step.caller.id, step.caller.roleId]), [
    ['sol', 'codex', '默认档', f.lead.id, 'commander'],
    ['claude-opus-4-6', 'antigravity', review.name, f.lead.id, 'commander']
  ]);
  assert.ok(steps.every(step => step.deskChatId));
  assert.notEqual(steps[0].deskChatId, steps[1].deskChatId);
});

test('cross-provider gear selection keeps persona, provider-specific service and a migrated ceiling',t=>{
  const {workflows,project,chat,bind,partner,store,workspace}=workbenchFixture(t);
  const gears=[first,{...review,provider:'antigravity',model:'gemini-3-pro'},
    {id:'ds',name:'DeepSeek',provider:'deepseek',model:'deepseek-pro',service:'cloud'},
    {id:'cb',name:'Hunyuan',provider:'codebuddy',model:'deepseek-pro'}];
  workflows.updateCompanion(partner.id,{gears});
  workflows.syncProviderPermissions('antigravity',{permissionMode:'allow-all',sandbox:false});
  bind(partner,first.id);
  putLegacyMember(store,'project_members',project.id,partner,{provider:'codex',access:'full',options:{permissionMode:'read-only'}});
  store.setSetting('workbench.chatPermissionCeilingsV1',false);
  workflows.migrateChatPermissionCeilings();
  const selected=bind(partner,review.id);
  assert.equal(selected.options.antigravity.permissionMode,'configured');
  assert.equal(selected.options.antigravity.sandbox,true);
  assert.equal(workflows.companion(partner.id).persona,partner.persona);
  assert.equal(bind(partner,'ds').options.deepseek.provider,'cloud');
  assert.equal(workflows.snapshotSpec(partner.id,{mode:'preset',gearId:'cb'}).service,'');
  const templates=new TemplatesManager({store,workflows,dataDir:workspace});
  assert.deepEqual(templates.importCompanionTemplates(templates.exportCompanionTemplate(partner.id)).imported[0].gears,
    workflows.companion(partner.id).gears);
});

test('legacy appearance migrates without replacing global runtime or an existing appearance',t=>{
  const {workflows,store,project,partner,lead}=workbenchFixture(t);
  putLegacyMember(store,'project_members',project.id,partner,{provider:'claude',model:'opus',portrait:'saved.png'});
  putLegacyMember(store,'project_members',project.id,lead,{portrait:'ignore.png'});
  store.setSetting('world.portraitBindings',{[lead.id]:'global.png'});
  store.setSetting('workbench.companionScopesV2',false);
  workflows.migrateProjectCompanionScopes();
  assert.deepEqual(store.setting('world.portraitBindings'),{[lead.id]:'global.png',[partner.id]:'saved.png'});
  assert.equal(workflows.companion(partner.id).model,partner.model);
  workflows.updateCompanion(partner.id,{model:'next-default'});
  assert.equal(workflows.snapshotSpec(partner.id).model,'next-default');
});

test('equal gears support cross-provider presets, promotion, deletion fallback, single-gear provider edits and adhoc seats', t => {
  const { workflows, store, chat, bind, partner, mounts, mount, workspace } = workbenchFixture(t);
  assert.equal(workflows.state().crossProviderGears, true);
  workflows.syncProviderPermissions('claude', { permissionMode: 'bypassPermissions' });
  workflows.syncProviderPermissions('antigravity', { mode: 'accept-edits', permissionMode: 'allow-all', sandbox: false });
  const templates = new TemplatesManager({ store, workflows, dataDir: workspace });
  const claudeGear = { id: 'cl', name: '克劳德', provider: 'claude', model: 'claude-sonnet-4-6', effort: 'high' };
  const deepseekGear = { id: 'ds', name: '深度求索', provider: 'deepseek', model: 'deepseek-pro', effort: '', service: 'cloud' };
  const agyGear = { id: 'ag', name: '霓虹', provider: 'antigravity', model: 'gemini-4-neon-xhigh', effort: 'xhigh' };

  const edit = gears => workflows.updateCompanion(partner.id, {
    gears, expectedGears: workflows.companion(partner.id).gears
  });

  // 1. Add multiple cross-provider gears while keeping equal-gear validation on foreign models.
  assert.throws(
    () => edit([first, { ...claudeGear, model: 'gpt-5-codex' }]),
    error => error.status === 400
  );
  const multi = edit([first, claudeGear, deepseekGear]);
  assert.equal(multi.provider, 'codex');
  assert.deepEqual(multi.gears.map(g => [g.id, g.provider, g.service || '']), [
    [first.id, 'codex', ''],
    ['cl', 'claude', ''],
    ['ds', 'deepseek', 'cloud']
  ]);

  assert.equal(bind(partner,'cl').options.claude.permissionMode,'bypassPermissions');
  const portable=templates.exportCompanionTemplate(partner.id);
  assert.deepEqual(templates.importCompanionTemplates(portable).imported[0].gears,multi.gears);

  edit([first,{...agyGear,id:'cl'},deepseekGear]);
  const edited=workflows.snapshotSpec(partner.id,undefined,chat);
  assert.deepEqual([edited.provider,edited.model,edited.options.permissionMode],
    ['antigravity',agyGear.model,'allow-all']);

  // 4. Promoting a cross-provider gear to first syncs top-level provider & resets incompatible options cleanly.
  const promoted = edit([agyGear, first, deepseekGear]);
  assert.equal(promoted.provider, 'antigravity');
  assert.equal(promoted.model, 'gemini-4-neon-xhigh');
  assert.equal(promoted.options.permissionMode, 'allow-all');

  // 5. Deleting the first gear hands leadership to the next (cross-provider) gear and reconciles references.
  const attached = mount({ builder: { mode: 'preset', gearId: agyGear.id } });
  const afterDelete = edit([deepseekGear]);
  assert.equal(afterDelete.provider, 'deepseek');
  assert.equal(afterDelete.service, 'cloud');
  assert.deepEqual(mounts.mountById(attached.id).seatGears.builder, { mode: 'preset', gearId: 'ds' });
  assert.equal(workflows.chatGearIds(chat.id)[partner.id], 'ds');
  assert.equal(store.chat(chat.id).provider, 'deepseek');

  // 6. Cross-provider adhoc seat gear is accepted and executes with target provider's global permissions.
  const updatedMount = mounts.saveMount(attached.chatId, {
    mountId: attached.id,
    seatGears: { inspector: { mode: 'adhoc', provider: 'claude', model: 'claude-sonnet-4-6', effort: 'high' } }
  });
  assert.equal(updatedMount.seatGears.inspector.provider, 'claude');
  const spec = workflows.snapshotSpec(partner.id, updatedMount.seatGears.inspector);
  assert.equal(spec.provider, 'claude');
  assert.equal(spec.model, 'claude-sonnet-4-6');
  assert.equal(spec.options.permissionMode, 'bypassPermissions');
});


test('reconciling a gear across Claude, Qoder and Antigravity preserves only explicit room readonly access', t => {
  const { workflows, store, room } = fixture(t);
  const gear = { id: 'changing', name: '跨厂档', provider: 'claude', model: 'sonnet', effort: '' };
  const buddy = workflows.createCompanion({ name: '跨厂伙伴', provider: 'claude', model: 'sonnet', options: {}, gears: [gear] });
  const writable = store.group('可写');
  workflows.addMember(room.id, buddy.id);
  workflows.addMember(writable.id, buddy.id);
  for (const [group, access, permissionMode] of [[room.id, 'readonly', 'dontAsk'],
    [writable.id, 'workspace', 'bypassPermissions'], [null, 'workspace', 'auto']]) {
    workflows.setMemberConfig(group, buddy.id, { access, options: { permissionMode } });
    workflows.setMemberConfig(group, buddy.id, { gearId: gear.id });
  }
  const switchGear = (provider, model) => workflows.updateCompanion(buddy.id, {
    gears: [buddy.gears[0], { ...gear, provider, model }]
  });
  for (const provider of ['qoder', 'qodercn']) {
    switchGear(provider, provider + '-model');
    assert.deepEqual(workflows.memberConfig(room.id, buddy.id).options, { permissionMode: 'default' });
    workflows.syncProviderPermissions(provider, { permissionMode: 'bypassPermissions' });
    assert.equal(workflows.effectiveCompanion(buddy.id, room.id).options.permissionMode, 'default');
    assert.equal(workflows.memberConfig(room.id, buddy.id).access, 'readonly');
  }
  workflows.syncProviderPermissions('antigravity', { permissionMode: 'allow-all', sandbox: false, mode: 'auto' });
  switchGear('antigravity', 'agy-model');
  const readonly = workflows.memberConfig(room.id, buddy.id);
  assert.equal(readonly.permissionProvider, 'antigravity');
  assert.equal(readonly.access, 'readonly');
  assert.deepEqual(readonly.options, { mode: 'auto', permissionMode: 'configured', sandbox: true });
  for (const target of [writable.id, null]) {
    const config = workflows.memberConfig(target, buddy.id);
    for (const key of ['access', 'options', 'permissionProvider']) assert.equal(Object.hasOwn(config, key), false, key);
    assert.deepEqual(workflows.effectiveCompanion(buddy.id, target).options,
      { mode: 'auto', permissionMode: 'allow-all', sandbox: false });
  }
});

test('companion template round-trip preserves inherited work mode, permission and sandbox', t => {
  const { workflows, store, workspace } = fixture(t);
  const sync = values => workflows.syncProviderPermissions('antigravity', values, { applyToChats: false });
  sync({ mode: 'plan', permissionMode: 'configured', sandbox: false });
  const original = workflows.createCompanion({ name: 'Template', provider: 'antigravity', access: 'workspace', options: {} });
  const templates = new TemplatesManager({ store, workflows, dataDir: workspace });
  const imported = templates.importCompanionTemplates(templates.exportCompanionTemplate(original.id)).imported[0];
  assert.deepEqual(workflows.companion(imported.id).rawOptions, { permissionMode: '' });
  sync({ mode: 'auto', permissionMode: 'allow-all', sandbox: true });
  for (const id of [original.id, imported.id]) {
    const comp = workflows.companion(id);
    assert.deepEqual(comp.options, { mode: 'auto', permissionMode: 'allow-all', sandbox: true });
    const desk = workflows.deskOptionsFor(comp);
    assert.equal(desk.mode, 'auto');
    assert.equal(desk.permissionMode, 'allow-all');
    assert.equal(desk.sandbox, true);
  }
});



for(const provider of ['ollama','deepseek']){
  test(`legacy imported ceilings survive ${provider} and a return to Antigravity`,t=>{
    const {workflows,store,workspace,bind}=workbenchFixture(t);
    const templates=new TemplatesManager({store,workflows,dataDir:workspace});
    const {bundles:[bundle]}=templates.importLegacyTemplateBundle({format:'starport-room-template',version:1,template:{
      name:'Legacy preset',members:[{slotId:'slot_a',config:{name:'Readonly',provider:'claude',model:'sonnet',
        access:'readonly',options:{permissionMode:'dontAsk'},gears:[
          {id:'custom',name:'Cross provider',provider,model:'test-model',...(provider==='deepseek'?{service:'cloud'}:{})},
          {id:'agy',name:'Antigravity',provider:'antigravity',model:'gemini-3-pro'},
        ]}}],
    }});
    const [companion]=bundle.companions;
    workflows.syncProviderPermissions('antigravity',{permissionMode:'allow-all',sandbox:false});
    assert.equal(bind(companion,'custom').provider,provider);
    const selected=bind(companion,'agy');
    assert.equal(selected.options.antigravity.sandbox,true);
    assert.equal(selected.options.antigravity.permissionMode,'configured');
    assert.equal(workflows.companion(companion.id).access,'readonly');
  });
}

test('legacy bundle import remains read-only when its first gear uses DeepSeek',t=>{
  const {workflows,store,workspace,bind}=workbenchFixture(t);
  const templates=new TemplatesManager({store,workflows,dataDir:workspace});
  const gears=[{id:'ds',name:'DeepSeek',provider:'deepseek',model:'deepseek-pro'},
    {id:'agy',name:'Antigravity',provider:'antigravity',model:'gemini-3-pro'}];
  const {bundles:[bundle]}=templates.importLegacyTemplateBundle({format:'starport-room-template',version:1,template:{
    name:'Legacy',members:[{slotId:'slot_a',config:{name:'Claude',provider:'claude',access:'workspace',
      permissionProvider:'claude',options:{permissionMode:'dontAsk'},gearVersion:2,gears}}],
  }});
  const [companion]=bundle.companions;
  assert.equal(companion.provider,'deepseek');
  assert.deepEqual(companion.gears,gears.map(gear=>({...gear,effort:''})));
  assert.equal(bind(companion,'agy').options.antigravity.sandbox,true);
});

test('exporting a Claude partner preserves its explicit plan mode and speed',t=>{
  const {workflows,store,workspace}=workbenchFixture(t);
  const templates=new TemplatesManager({store,workflows,dataDir:workspace});
  const buddy=workflows.createCompanion({name:'Claude',provider:'claude',model:'sonnet',
    access:'workspace',options:{permissionMode:'plan',fastMode:false}});
  const exported=templates.exportCompanionTemplate(buddy.id);
  assert.deepEqual(exported.template.options,{permissionMode:'plan',fastMode:false});
  const [imported]=templates.importCompanionTemplates(exported).imported;
  assert.equal(workflows.snapshotSpec(imported.id).options.permissionMode,'plan');
  assert.equal(workflows.snapshotSpec(imported.id).options.fastMode,false);
});

test('a migrated Claude ceiling survives MiniMax and applies to a real Codex turn',async t=>{
  let actualSandbox;
  const {workflows,store,project,chat,bind,runner}=workbenchFixture(t,async({options,emit})=>{
    actualSandbox=options.sandbox;
    emit({type:'replace',text:'Reviewed'});
  });
  const buddy=workflows.createCompanion({name:'Readonly',provider:'claude',model:'sonnet',access:'full',gears:[
    {id:'mini',name:'MiniMax',provider:'mcode',model:'minimax/model#thinking'},
    {id:'cx',name:'Codex',provider:'codex',model:'sol'},
  ]});
  bind(buddy,'default');
  putLegacyMember(store,'project_members',project.id,buddy,{provider:'claude',access:'readonly',options:{permissionMode:'dontAsk'}});
  store.setSetting('workbench.chatPermissionCeilingsV1',false);
  workflows.migrateChatPermissionCeilings();
  assert.equal(bind(buddy,'mini').options.mcode.permissionMode,'plan');
  assert.equal(bind(buddy,'cx').options.codex.sandbox,'read-only');
  await (await runner.start(chat.id,'Verify the permission ceiling')).done;
  assert.equal(actualSandbox,'read-only');

  const backup=store.export();
  assert.equal(backup.chatPermissionCeilings.length,1);
  const restored=new Store(':memory:');
  t.after(()=>restored.close());
  restored.import(backup);
  const imported=new Workflows({store:restored,runner:{},dataDir:workflows.dataDir,recoverOnInit:false});
  t.after(()=>imported.close());
  const [restoredChat]=restored.list('workbench').chats;
  assert.equal(imported.bindWorkbenchCompanion(restoredChat,{companionId:buddy.id,gearId:'cx'}).options.codex.sandbox,'read-only');
});

test('a migrated MiniMax plan remains restrictive when switching to Codex or Claude',t=>{
  const {workflows,store,project,bind}=workbenchFixture(t);
  const buddy=workflows.createCompanion({name:'MiniMax plan',provider:'mcode',model:'minimax/model',gears:[
    {id:'cx',name:'Codex',provider:'codex',model:'sol'},
    {id:'cc',name:'Claude',provider:'claude',model:'sonnet'},
  ]});
  bind(buddy,'default');
  putLegacyMember(store,'project_members',project.id,buddy,{provider:'mcode',access:'workspace',options:{permissionMode:'plan'}});
  store.setSetting('workbench.chatPermissionCeilingsV1',false);
  workflows.migrateChatPermissionCeilings();
  assert.equal(bind(buddy,'cx').options.codex.sandbox,'read-only');
  assert.ok(['plan','dontAsk'].includes(bind(buddy,'cc').options.claude.permissionMode));
  assert.equal(bind(buddy,'default').options.mcode.permissionMode,'plan');
});
