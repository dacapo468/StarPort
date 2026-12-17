import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub } from '../src/server.mjs';

const registry = {
  resolve: () => ({ command: process.execPath, prefixArgs: [] }),
  probe: async () => ({ loggedIn: true }),
  list: async () => [], models: async () => ({ models: [{ id: "sol", effort: { choices: [{ value: "high" }] } }] }), record() {}
};

test('standalone turns use the actual replying companion and apply a gear only to its call', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-call-gears-'));
  let offered, launch;
  const hub = createHub({
    port: 0, mobilePort: 0, dataDir: dir, registry,
    implementations: {
      claude: async ({ contextTools, emit }) => {
        const call = contextTools.definitions.find(tool => tool.name === 'starport_companion_call');
        offered = call;
        if (!call) return emit({ type: 'final-answer', text: '无可调用伙伴' });
        assert.match(call.description, /currently callable companions/);
        assert.ok(call.inputSchema.properties.gear);
        const start = (companion, gear) => contextTools.call(call.name, { companion, gear, task: '查资料' });
        await assert.rejects(start(undefined, 'sOL'), /请指明伙伴名称或 ID/);
        await assert.rejects(start('ChatGPT', 'missing'), /未配置档位/);
        const job = await start('ChatGPT', 'SOL');
        assert.equal(job.gearName, 'Sol');
        let result;
        do result = await contextTools.call('starport_companion_wait', { callId: job.callId, seconds: 1 });
        while (result.status === 'running');
        assert.equal(result.status, 'done', result.error);
        emit({ type: 'final-answer', text: result.output });
      },
      codex: async ({ options, emit }) => {
        launch = { model: options.model, effort: options.effort, sandbox: options.sandbox };
        emit({ type: 'final-answer', text: '档位核对完成' });
      }
    }
  });
  t.after(async () => { await hub.close(); await rm(dir, { recursive: true, force: true, maxRetries: 5 }); });
  const { store, runner, workflows } = hub;
  const lead = workflows.createCompanion({ name: 'Claude', provider: 'claude', model: 'lead-model' });
  const second = workflows.createCompanion({ name: '第二位', provider: 'claude', model: 'second-model', callTargets: [] });
  const worker = workflows.createCompanion({
    name: 'ChatGPT', provider: 'codex', access: 'readonly', options: { permissionMode: 'read-only' }, gearVersion: 2,
    gears: [
      { id: 'astra', name: 'Astra', provider: 'codex', model: 'astra' },
      { id: 'review', name: 'Sol', provider: 'codex', model: 'sol', effort: 'high' }
    ]
  });
  const other = workflows.createCompanion({
    name: '另一位', provider: 'codex', gearVersion: 2,
    gears: [{ id: 'other-sol', name: 'sol', provider: 'codex', model: 'fixture' }]
  });
  const unready = workflows.createCompanion({ name: '未就绪', provider: 'codex', gears: [], gearVersion: 2 });
  workflows.saveSettings({ companionCallAllowlist: { [worker.id]: ['astra', 'review'], [other.id]: ['other-sol'] } });
  const chat = store.newChat({ title: '游离验收', provider: 'claude', workspace: dir, project_bound: 1 });
  const bind = id => store.setSetting('world.chatCompanions', { [chat.id]: id });
  bind(lead.id);
  workflows.rememberDirectGear('default', worker.id, 'astra');
  const before = workflows.lastDirectGearIds(true).default[worker.id];
  const turn = await runner.start(chat.id, '请调用伙伴 ChatGPT 的 Sol 档位去查资料');
  await turn.done;
  const answer = store.messageById(chat.id, turn.assistant.id);
  assert.equal(answer.details.finalAnswer || answer.content, '档位核对完成', answer.details.error);
  assert.doesNotMatch(offered.description, /未就绪|第二位/);
  assert.deepEqual(launch, { model: 'sol', effort: 'high', sandbox: 'read-only' });
  const [card] = store.messages(chat.id).flatMap(message => message.details?.workflowRun?.kind === 'call' ? [message.details.workflowRun] : []);
  assert.deepEqual(card.caller, { id: lead.id, name: lead.name });
  assert.equal(card.parentCallId, null);
  assert.equal(card.steps[0].gearName, 'Sol');
  assert.equal(workflows.lastDirectGearIds(true).default[worker.id], before);
  assert.equal(workflows.workbenchGear(workflows.companion(worker.id), chat).id, 'astra');

  bind(second.id);
  const switched = await runner.start(chat.id, '看看现在有哪些伙伴可调用');
  await switched.done;
  const switchedAnswer = store.messageById(chat.id, switched.assistant.id);
  assert.equal(switchedAnswer.details.finalAnswer || switchedAnswer.content, '无可调用伙伴');
  assert.equal(offered, undefined);

  const pointed = await workflows.dispatch(chat.id, { text: '@第二位 用你自己的身份回复' });
  await runner.active.get(chat.id)?.done;
  const directReply = store.messageById(chat.id, pointed.message.id);
  assert.equal(directReply.details.workflowRun, undefined);
  assert.equal(directReply.details.replyAuthor.id, second.id);
});

test('parallel same-companion call branches keep their exact parent IDs, permissions, and depth', {timeout:30000}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-self-calls-'));
  const leavesReady = Promise.withResolvers(), releaseLeaves = Promise.withResolvers();
  const launches = new Map(), firstPackets = new Map();
  let leaves = 0;
  const start = (tools, gear, task) => tools.call('starport_companion_call', { companion: 'worker', gear, task });
  async function collect(tools, job) {
    let result;
    do result = await tools.call('starport_companion_wait', { callId: job.callId, seconds: 1 });
    while (result.status === 'running');
    assert.equal(result.status, 'done', result.error);
  }
  const implementation = async ({ prompt, options, contextTools, emit }) => {
    const task = prompt.match(/## .+ 交给你的任务\n([^\n]+)/)?.[1];
    if (!task) {
      const jobs = await Promise.all([start(contextTools, 'Astra', 'same'), start(contextTools, 'Sol', 'switch')]);
      await Promise.all(jobs.map(job => collect(contextTools, job)));
    } else {
      launches.set(task, { model: options.model, sandbox: options.sandbox, permissionMode: options.permissionMode });
      if (task.startsWith('leaf-')) {
        assert.ok(!contextTools.definitions.some(tool => tool.name === 'starport_companion_call'));
        if (++leaves === 2) leavesReady.resolve();
        await releaseLeaves.promise;
      } else if (task.startsWith('nested-')) {
        await collect(contextTools, await start(contextTools, 'Astra', task.replace('nested-', 'leaf-')));
      } else {
        const gear = task === 'same' ? 'Astra' : 'Sol';
        await collect(contextTools, await start(contextTools, gear, 'nested-' + task));
      }
    }
    emit({ type: 'final-answer', text: 'accepted' });
  };
  const hub = createHub({ port: 0, mobilePort: 0, dataDir: dir, registry, implementations: { codex: implementation, claude: implementation } });
  t.after(async () => { releaseLeaves.resolve(); await hub.close(); await rm(dir, { recursive: true, force: true, maxRetries: 5 }); });
  const { store, runner, workflows } = hub;
  workflows.deskPollMs = 20;
  const worker = workflows.createCompanion({
    name: 'Worker', provider: 'codex', access: 'full', gearVersion: 2, callTargets: ['worker'],
    gears: [
      { id: 'astra', name: 'Astra', provider: 'codex', model: 'astra' },
      { id: 'sol', name: 'Sol', provider: 'claude', model: 'sol' }
    ]
  }, { id: 'worker' });
  const chat = store.newChat({ provider: 'codex', workspace: dir, options: { codex: { model: 'astra', permissionMode: 'ask', sandbox: 'read-only' } } });
  workflows.saveSettings({ companionCallMode: 'auto', companionCallAllowlist: { worker: ['astra', 'sol'] } });
  store.setSetting('world.chatCompanions', { [chat.id]: worker.id });
  const publish = workflows.broadcastRaw;
  workflows.broadcastRaw = (event, packet) => {
    const card = packet.message?.details?.workflowRun;
    if (event === 'message' && card?.kind === 'call' && !firstPackets.has(card.id)) firstPackets.set(card.id, card.parentCallId);
    publish(event, packet);
  };
  const port = await hub.listen();
  async function cards() {
    const res = await fetch('http://127.0.0.1:' + port + '/api/chats/' + chat.id + '/messages', {headers: {'X-Hub-Token': hub.token}});
    assert.equal(res.status, 200);
    return new Map((await res.json()).messages.flatMap(({ details: { workflowRun } }) => workflowRun?.kind === 'call'
      ? [[workflowRun.steps[0].task, workflowRun]] : []));
  }
  const turn = await runner.start(chat.id, 'Start two calls to the same companion.');
  await Promise.race([leavesReady.promise, turn.done]);
  assert.equal(leaves, 2, store.messageById(chat.id, turn.assistant.id)?.details.error);
  function assertTree(rows, status) {
    assert.equal(rows.size, 6);
    assert.equal(new Set([...rows.values()].map(row => row.steps[0].deskChatId)).size, 6);
    for (const branch of ['same', 'switch']) {
      const root = rows.get(branch), nested = rows.get('nested-' + branch), leaf = rows.get('leaf-' + branch);
      assert.deepEqual([root.parentCallId, nested.parentCallId, leaf.parentCallId], [null, root.id, nested.id]);
      for (const row of [root, nested, leaf]) {
        assert.equal(row.status, status);
        assert.equal(firstPackets.get(row.id), row.parentCallId);
      }
    }
  }
  assertTree(await cards(), 'running');
  assert.deepEqual(launches.get('same'), { model: 'astra', sandbox: 'read-only', permissionMode: 'ask' });
  assert.equal(launches.get('switch').model, 'sol');
  assert.equal(launches.get('switch').permissionMode, 'plan');
  assert.equal(launches.get('leaf-switch').sandbox, 'read-only');
  releaseLeaves.resolve();
  await turn.done;
  const answer = store.messageById(chat.id, turn.assistant.id);
  assert.equal(answer.details.finalAnswer || answer.content, 'accepted', answer.details.error);
  assertTree(await cards(), 'done');
});

test('startup drops populated legacy authorization tables and never copies their targets', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-old-call-tables-'));
  const hubOptions = { port: 0, mobilePort: 0, dataDir: dir, registry };
  const old = createHub(hubOptions);
  const a = old.workflows.createCompanion({ name: 'A', provider: 'codex', model: 'fixture' });
  const b = old.workflows.createCompanion({ name: 'B', provider: 'codex', model: 'fixture' });
  const c = old.workflows.createCompanion({ name: 'C', provider: 'codex', model: 'fixture' });
  const project = old.store.workbench.create({ name: '旧项目' });
  const room = old.store.group('旧房间');
  const chat = old.store.newChat({ title: '旧对话', project_id: project.id, project_bound: 1, workspace: dir });
  await old.close();

  const db = new DatabaseSync(join(dir, 'hub.sqlite'));
  for (const table of ['room_calls', 'project_calls']) {
    db.exec('CREATE TABLE ' + table + ' (group_id TEXT, caller_id TEXT, callee_id TEXT)');
    db.prepare('INSERT INTO ' + table + ' VALUES (?,?,?)').run(table === 'room_calls' ? room.id : project.id, a.id, b.id);
  }
  db.close();

  const upgraded = createHub(hubOptions);
  t.after(async () => { await upgraded.close(); await rm(dir, { recursive: true, force: true, maxRetries: 5 }); });
  assert.deepEqual(upgraded.store.db.prepare("SELECT name FROM sqlite_master WHERE name IN ('room_calls','project_calls')").all(), []);
  const { workflows, store } = upgraded;
  const callees = () => workflows.callGrant(store.chat(chat.id), { companionId: a.id, requestText: '请调用伙伴' })?.callees.map(callee => callee.id);
  assert.deepEqual(callees(), [a.id, b.id, c.id]);
  workflows.updateCompanion(a.id, { callTargets: [] });
  assert.deepEqual(callees(), [a.id, b.id, c.id]);
  workflows.saveSettings({ companionCallAllowlist: {} });
  assert.equal(callees(), undefined);
});

test('legacy disabled setting and intersection of custom callers migrate once with stable gear IDs', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-call-migration-'));
  const options = { port: 0, mobilePort: 0, dataDir: dir, registry };
  const old = createHub(options);
  const a = old.workflows.createCompanion({name:'A',provider:'codex',model:'fixture'});
  const b = old.workflows.createCompanion({name:'B',provider:'codex',model:'fixture'});
  const c = old.workflows.createCompanion({name:'C',provider:'codex',model:'fixture'});
  old.workflows.updateCompanion(a.id,{callTargets:[a.id,b.id]});
  old.workflows.updateCompanion(c.id,{callTargets:[b.id,c.id]});
  old.store.setSetting('workflows.settings',{companionCallsEnabled:false});
  await old.close();

  const hub = createHub(options);
  t.after(async () => { await hub.close(); await rm(dir,{recursive:true,force:true,maxRetries:5}); });
  const {workflows}=hub;
  assert.equal(workflows.settings().companionCallMode,'architecture');
  assert.deepEqual(workflows.settings().companionCallAllowlist,{[b.id]:b.gears.map(gear=>gear.id)});
  workflows.updateCompanion(a.id,{callTargets:[]});
  assert.deepEqual(workflows.settings().companionCallAllowlist,{[b.id]:b.gears.map(gear=>gear.id)});
});

test('an excluded pinned gear cannot be used explicitly or by default, including in nested calls', async t => {
  const dir=await mkdtemp(join(tmpdir(),'starport-call-allowlist-'));
  const actual=[];
  const hub=createHub({port:0,mobilePort:0,dataDir:dir,registry,implementations:{
    codex:async({unattended,options,contextTools,emit})=>{
      const call=(companion,task,gear)=>contextTools.call('starport_companion_call',{companion,task,...gear?{gear}:{}});
      const wait=({callId})=>contextTools.call('starport_companion_wait',{callId,seconds:5});
      if(!unattended){
        await assert.rejects(call('worker','blocked','blocked'),/未配置档位/);
        const result=await wait(await call('worker','nested'));
        assert.equal(result.status,'done',result.error);
      }else{
        actual.push(options.model);
        if(actual.length===1){
          await assert.rejects(call('leaf','blocked','blocked'),/未配置档位/);
          const result=await wait(await call('leaf','fallback'));
          assert.equal(result.status,'done',result.error);
        }
      }
      emit({type:'final-answer',text:'done'});
    }
  }});
  t.after(async()=>{await hub.close();await rm(dir,{recursive:true,force:true,maxRetries:5});});
  const {store,runner,workflows}=hub;
  for(const id of ['worker','leaf']){
    workflows.createCompanion({name:id,provider:'codex',gearVersion:2,gears:[
      {id:'blocked',name:'Blocked',provider:'codex',model:id+'-blocked'},
      {id:'allowed',name:'Allowed',provider:'codex',model:id+'-allowed'}
    ]},{id});
    workflows.rememberDirectGear('default',id,'blocked');
  }
  workflows.saveSettings({companionCallAllowlist:{worker:['allowed'],leaf:['allowed']}});
  const chat=store.newChat({provider:'codex',workspace:dir,options:{codex:{model:'root-model'}}});
  const started=await runner.start(chat.id,'请找几个伙伴一起完成');
  await started.done;
  assert.equal(store.messageById(chat.id,started.assistant.id).status,'complete');
  assert.deepEqual(actual,['worker-allowed','leaf-allowed']);
  const {gears}=workflows.companion('worker');
  workflows.updateCompanion('worker',{gears:gears.filter(gear=>gear.id!=='allowed')});
  assert.deepEqual(workflows.settings().companionCallAllowlist,{leaf:['allowed']});
});
