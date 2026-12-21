import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub } from '../src/server.mjs';
import { Store } from '../src/storage.mjs';
import { Workflows } from '../src/workflows.mjs';
import { WorldRealm } from '../src/plugins/world.mjs';

const directory = t => {
  const dir = mkdtempSync(join(tmpdir(), 'starport-companion-order-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const add = workflows => ['甲', '乙', '丙', '丁'].map(name => workflows.createCompanion({ name, provider: 'codex' }).id);
test('legacy placed companions migrate their ordering into the single scene', async t => {
  const dataDir=directory(t),path=join(dataDir,'test.db');
  const legacy=new Store(path);
  const old=new Workflows({store:legacy,dataDir,runner:{}});
  legacy.db.exec('ALTER TABLE room_members DROP COLUMN sort_order');
  const [a,b,c,d]=add(old);
  const room=legacy.group('旧归属').id;
  legacy.newChat({group_id:room,title:'活跃对话'});
  const insert=legacy.db.prepare('INSERT INTO room_members(group_id,companion_id,added) VALUES(?,?,?)');
  for(const id of [b,a,c])insert.run(room,id,'2026-12-03');
  legacy.setSetting('world.sceneMigratedV1',false);
  legacy.close();

  {
    const store=new Store(path);
    const workflows=new Workflows({store,dataDir,runner:{}});
    const world=new WorldRealm(store);
    try{
      const roster=()=>world.getLayout('default').residents.map(row=>row.companionId);
      assert.deepEqual(roster(),[b,a,c]);
      assert.deepEqual(world.moveDefaultWorkbenchMember(c,b),[c,b,a]);
      await assert.rejects(async()=>world.moveDefaultWorkbenchMember(d,null),{status:404});
      assert.throws(()=>world.moveDefaultWorkbenchMember(a,d),{status:409});
      world.setDefaultWorkbenchPresence(d,true);
      assert.deepEqual(roster(),[c,b,a,d]);
    }finally{world.close();await workflows.close();store.close();}
  }

  const reopened=new Store(path);
  const world=new WorldRealm(reopened);
  try{
    assert.deepEqual(world.getLayout('default').residents.map(row=>row.companionId),[c,b,a,d]);
  }finally{world.close();reopened.close();}
});

test('standalone workbench uses the persisted workflow order and appends new companions', t => {
  const dataDir = directory(t);
  const store = new Store(':memory:');
  t.after(() => store.close());
  const events = [];
  const workflows = new Workflows({ store, dataDir, runner: {}, broadcast: (...args) => events.push(args) });
  const [a, b, , d] = add(workflows);
  const initial = workflows.state().workbenchOrder;
  const wanted = [d, ...initial.filter(id => id !== d)];
  assert.deepEqual(workflows.moveMember('default', d, initial[0]), {
    ok: true, members: wanted
  });
  assert.deepEqual(events.at(-1), ['workflows', { reason: 'workbench' }]);
  const next = workflows.createCompanion({ name: '新伙伴', provider: 'codex' }).id;
  assert.deepEqual(workflows.state().workbenchOrder, [...wanted, next]);
  assert.throws(() => workflows.moveMember(null, 'missing', null), { status: 404 });
  assert.throws(() => workflows.moveMember(null, a, 'missing'), { status: 409 });
  assert.throws(() => workflows.moveMember(null, b, false), { status: 400 });
});

test('workbench HTTP moves persist whole resident records and publish SSE updates', { timeout: 15000 }, async t => {
  const dataDir = directory(t);
  const registry = { list: async () => [], resolve: () => null, record() {} };
  const hub = createHub({ port: 0, dataDir, registry });
  const events = new AbortController();
  try {
    const [a, b, c] = add(hub.workflows);
    const base = 'http://127.0.0.1:' + await hub.listen();
    const request = (path, body, signal) => fetch(base + path, {
      ...(body !== undefined ? { method: 'POST', body: JSON.stringify(body) } : {}),
      headers: { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' },
      signal
    });
    const order = hub.workflows.workbenchOrder();
    const displayOrder = [c, ...order.filter(id => id !== c)];
    assert.equal(hub.workflows.state().workbenchOrderCustom, false);
    const move = body => request('/api/workbench/roster/members/' + b + '/move', body);
    for (const invalid of [displayOrder.slice(1), [...displayOrder.slice(1), b], [...displayOrder.slice(1), 'unknown']]) {
      assert.equal((await move({ before: null, baseOrder: invalid, expectedCustom: false })).status, 409);
    }
    assert.deepEqual(hub.workflows.state().workbenchOrder, order);
    const manualOrder = [...displayOrder.filter(id => id !== b), b];
    const firstMove = await move({ before: null, baseOrder: displayOrder, expectedCustom: false });
    assert.equal(firstMove.status, 200);
    assert.equal((await firstMove.json()).workbenchOrderCustom, true);
    assert.deepEqual(hub.workflows.state().workbenchOrder, manualOrder);
    assert.equal((await move({ before: a, baseOrder: displayOrder, expectedCustom: false })).status, 409);
    assert.deepEqual(hub.workflows.state().workbenchOrder, manualOrder);
    const customMove = await move({ before: a, baseOrder: manualOrder, expectedCustom: true });
    assert.equal(customMove.status, 200);
    const currentOrder = (await customMove.json()).members;
    assert.notDeepEqual(currentOrder, manualOrder);
    assert.equal((await move({ before: null, baseOrder: manualOrder, expectedCustom: true })).status, 409);
    assert.deepEqual(hub.workflows.state().workbenchOrder, currentOrder);
    assert.equal((await move({ before: null })).status, 200);
    assert.equal(hub.workflows.state().workbenchOrderCustom, true);
    const world = new WorldRealm(hub.store);
    for (const id of [a, b, c]) world.setDefaultWorkbenchPresence(id, true);
    const layout = world.getLayout('default');
    const resident = layout.residents.find(r => r.companionId === a);
    Object.assign(resident, { x: -3.25, y: 0.5, z: 7.5, rot: 0.7, mode: 'stand', deskId: null });
    world.saveLayout('default', layout);
    const before = world.getLayout('default');
    const ids = before.residents.filter(r => r.companionId).map(r => r.companionId);
    const ordered = [c, ...ids.filter(id => id !== c)];
    const stream = (await request('/api/events', undefined, events.signal)).body.getReader();
    await stream.read();
    const reorder= (companionId,before)=>request('/api/world/default-roster',{companionId,before});
    const response = await reorder(c, ids[0]);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, sceneCompanionIds: ordered });
    const event = new TextDecoder().decode((await stream.read()).value);
    assert.match(event, /event: workflows\r?\ndata: \{"reason":"workbench"\}/);
    assert.deepEqual((await (await request('/api/world/companions')).json()).sceneResidents.map(row=>row.companionId), ordered);
    const after = world.getLayout('default');
    assert.deepEqual(new Map(after.residents.map(r => [r.id, r])), new Map(before.residents.map(r => [r.id, r])));
    world.saveLayout('default', before);
    assert.deepEqual(world.getLayout('default').residents.map(r => r.id), after.residents.map(r => r.id));
    assert.equal((await reorder('missing',null)).status, 404);
    assert.equal((await reorder(b,'missing')).status, 409);
    assert.equal((await reorder(b,[])).status, 400);
    const direct = await request('/api/world/default-roster', { companionId: c, before: null });
    assert.deepEqual((await direct.json()).sceneCompanionIds, [...ordered.slice(1), c]);
  } finally {
    events.abort();
    await hub.close();
  }
});
