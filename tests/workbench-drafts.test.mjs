import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { Store } from '../src/storage.mjs';
import { WorkbenchDrafts } from '../src/workbench-drafts.mjs';

const source = readFileSync(new URL('../public/workbench-drafts.js', import.meta.url), 'utf8');

function page(drafts, chat, { localTime = 500, serverTime = 10000, mobile = true, storage } = {}) {
  const values = {};
  const prompt = { value: '' };
  const document = new EventTarget();
  document.getElementById = () => null;
  document.hidden = false;
  const state = { chat, chats: [chat] };
  const draftKey = id => 'hub-draft-' + (id || state.chat?.id || 'new');
  let composing = false, deferred = [], heldWrite;
  const ctx = {
    crypto: globalThis.crypto, TextEncoder, document, window: new EventTarget(), state, draftKey, $: () => prompt,
    localStorage: storage || Object.assign(values, {
      getItem(key) { return this[key] ?? null; },
      setItem(key, value) { this[key] = String(value); },
      removeItem(key) { delete this[key]; }
    }),
    navigator: { onLine: true }, performance: { timeOrigin: localTime, now: () => 0 },
    setTimeout: () => 1, clearTimeout() {}, renderComposerAction() {},
    fetch: async () => ({}), token: 'test-token',
    t: value => value, applyLanguage: value => { ctx.language = value; },
    restoreDraft() { prompt.value = ctx.StarportDrafts?.text?.() ?? (ctx.localStorage.getItem(draftKey()) || ''); },
    StarportMobileOffline: mobile ? { online: true } : undefined,
    StarportComposer: {
      cancelComposition() { composing = false; deferred = []; },
      afterComposition(key, callback) {
        if (!composing) return false;
        deferred.push(callback);
        return true;
      }
    },
    async api(path, method, payload) {
      if (path.endsWith('draft-meta')) return { serverTime };
      if (method === 'PUT') {
        if (heldWrite) await heldWrite;
        return drafts.write(chat.id, payload);
      }
      return { draft: drafts.read(chat.id) };
    }
  };
  runInNewContext(source, ctx);
  return {
    ctx, draft: ctx.StarportDrafts, prompt,
    hold(promise) { heldWrite = promise; },
    composing(value) {
      composing = value;
      if (!value) {
        const callbacks = deferred;
        deferred = [];
        callbacks.forEach(callback => callback());
      }
    }
  };
}

test('server drafts survive a SQLite reopen and clear atomically with chat deletion', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starport-versioned-draft-'));
  let active;
  t.after(async () => { active?.db.close(); await rm(dir, { recursive: true, force: true }); });
  const file = join(dir, 'starport.sqlite');
  const first = active = new Store(file);
  const chat = first.newChat({ project_bound: true, world_visible: false });
  const record = new WorkbenchDrafts(first, () => {}, () => 10000);
  record.write(chat.id, { baseRevision: 0, clientId: 'desktop', opId: 'saved', text: 'retained', editedAt: 10000 });
  first.db.close();
  const second = active = new Store(file);
  const reopened = new WorkbenchDrafts(second, () => {}, () => 10000);
  assert.equal(reopened.read(chat.id).text, 'retained');
  second.deleteChat(chat.id);
  assert.throws(() => reopened.read(chat.id), { status: 404 });
});

test('IME and unfocused local edits are protected, and the losing text can be recovered', async t => {
  const store = new Store(':memory:');
  t.after(() => store.db.close());
  let now = 10000;
  const chat = store.newChat({ project_bound: true });
  const drafts = new WorkbenchDrafts(store, () => {}, () => now);
  const phone = page(drafts, chat, { localTime: 123456789 });
  await phone.draft.configureClock();
  await phone.draft.pull(chat.id);
  phone.composing(true);
  phone.prompt.value = 'preedit';
  const write = (text, baseRevision) => drafts.write(chat.id, {
    baseRevision, clientId: 'desktop', opId: 'remote-' + now, text, editedAt: now
  });
  write('from desktop', 0);
  await phone.draft.pull(chat.id, 1);
  assert.equal(phone.prompt.value, 'preedit');
  phone.composing(false);
  assert.equal(phone.prompt.value, 'from desktop');

  phone.draft.edit(chat.id, 'unfocused pending');
  phone.prompt.value = 'unfocused pending';
  let release;
  phone.hold(new Promise(resolve => { release = resolve; }));
  now += 100;
  write('a newer edit', 1);
  const pull = phone.draft.pull(chat.id, 2);
  assert.equal(phone.prompt.value, 'unfocused pending');
  release();
  await pull;
  assert.equal(phone.prompt.value, 'a newer edit');
  assert.equal(JSON.parse(phone.ctx.localStorage.getItem('starport-draft-recovery:' + chat.id))[0].text, 'unfocused pending');
});

test('route handoff retains pending operations and the language override, and revocation purges them', async t => {
  const store = new Store(':memory:');
  t.after(() => store.db.close());
  const chat = store.newChat({ project_bound: true });
  const drafts = new WorkbenchDrafts(store, () => {}, () => 10000);
  const previous = page(drafts, chat);
  await previous.draft.configureClock();
  previous.draft.edit(chat.id, 'offline draft');
  previous.draft.edit('new', 'new conversation');
  previous.draft.language('zh');
  const before = previous.draft.capture(chat.id, 'offline draft');
  const next = page(drafts, chat);
  next.draft.importState(previous.draft.exportState());
  assert.equal(next.prompt.value, 'offline draft');
  assert.equal(next.ctx.language, 'zh');
  assert.equal(JSON.parse(next.ctx.localStorage.getItem('starport-draft-pending:' + chat.id + ':' + before.clientId)).opId, before.opId);
  await next.draft.pull(chat.id);
  assert.equal(drafts.read(chat.id).text, 'offline draft');
  next.draft.clear();
  assert.equal(next.ctx.localStorage.getItem('hub-draft-' + chat.id), null);
  assert.equal(next.ctx.localStorage.getItem('starport-draft-meta:' + chat.id), null);
  assert.equal(next.ctx.localStorage.getItem('starport-mobile-language-override'), null);
});

for (const order of ['saved suffix first', 'receipt before suffix', 'in-flight partial save']) {
  test('send receipt preserves the intended draft for ' + order, t => {
    const store = new Store(':memory:');
    t.after(() => store.db.close());
    const chat = store.newChat({ project_bound: true });
    const engine = new WorkbenchDrafts(store, () => {}, () => 1000);
    const a = {text:'A', clientId:'desk', opId:'a', baseRevision:0, editedAt:999, ordinal:1, appendId:'chain'};
    const ab = {...a, text:'AB', opId:'ab', editedAt:1000, ordinal:2};
    const receipt = operation => ({...operation, length:operation.text.length, source:'desk'});
    if (order === 'saved suffix first') {
      engine.write(chat.id, a);
      engine.write(chat.id, ab);
      engine.consume(chat.id,receipt(a));
    } else if (order === 'receipt before suffix') {
      engine.consume(chat.id,receipt(a));
      engine.write(chat.id,ab);
    } else {
      engine.write(chat.id,a);
      engine.consume(chat.id,receipt(ab));
      engine.write(chat.id,a);
      engine.write(chat.id,ab);
    }
    assert.equal(engine.read(chat.id).text,order === 'in-flight partial save' ? '' : 'B');
  });
}

test('same-origin windows do not adopt a shared stored revision as their own displayed revision', async t => {
  const store = new Store(':memory:');
  t.after(() => store.db.close());
  const chat = store.newChat({ project_bound:true });
  const engine = new WorkbenchDrafts(store, () => {}, () => 10000);
  const writer = page(engine,chat);
  const reader = page(engine,chat,{ storage:writer.ctx.localStorage });
  await writer.draft.configureClock();
  await reader.draft.pull(chat.id);
  writer.draft.edit(chat.id,'from writer');
  await writer.draft.pull(chat.id);
  const version = engine.read(chat.id).revision;
  await reader.draft.pull(chat.id,version);
  assert.equal(reader.prompt.value,'from writer');
  reader.composing(true);
  reader.prompt.value = 'preedit';
  writer.draft.edit(chat.id,'next from writer');
  await writer.draft.pull(chat.id);
  const event = new Event('storage');
  Object.assign(event,{ key:'starport-draft-meta:'+chat.id,
    newValue:writer.ctx.localStorage.getItem('starport-draft-meta:'+chat.id) });
  reader.ctx.window.dispatchEvent(event);
  assert.equal(reader.prompt.value,'preedit');
  reader.composing(false);
  assert.equal(reader.prompt.value,'next from writer');

  await reader.draft.configureClock();
  reader.draft.edit(chat.id,'older unsynced edit');
  reader.prompt.value = 'older unsynced edit';
  writer.draft.edit(chat.id,'newer accepted edit');
  await writer.draft.pull(chat.id);
  const later = new Event('storage');
  Object.assign(later,{ key:event.key, newValue:writer.ctx.localStorage.getItem(event.key) });
  reader.ctx.window.dispatchEvent(later);
  assert.equal(reader.prompt.value,'older unsynced edit');
  await reader.draft.pull(chat.id);
  assert.equal(engine.read(chat.id).text,'newer accepted edit');
  assert.equal(reader.prompt.value,'newer accepted edit');
});

test('sequential synchronized edits create no recovery copies and conflict storage is bounded', async t => {
  const store = new Store(':memory:');
  t.after(() => store.db.close());
  let now = 10000;
  const chat = store.newChat({project_bound:true});
  const engine = new WorkbenchDrafts(store, () => {}, () => now);
  const viewer = page(engine,chat);
  for (let revision=0; revision<40; revision++) {
    now++;
    engine.write(chat.id, {clientId:'other',opId:'edit-'+revision,baseRevision:revision,editedAt:now,text:'edit '+revision});
    await viewer.draft.pull(chat.id,revision+1);
  }
  const key = 'starport-draft-recovery:'+chat.id;
  assert.equal(viewer.ctx.localStorage.getItem(key),null);
  for(let n=0;n<12;n++) viewer.draft.recover(chat.id,n+'字'.repeat(50000),'lost-'+n);
  viewer.draft.recover(chat.id,'duplicate','lost-11');
  const copies = JSON.parse(viewer.ctx.localStorage.getItem(key));
  assert.ok(copies.length<=4);
  assert.ok(Buffer.byteLength(copies.map(row=>row.text).join(''))<=480000);
  assert.equal(copies.filter(row=>row.opId==='lost-11').length,1);
  assert.ok(copies[0].text.startsWith('11'));
  const messages = { hidden: true, querySelector: () => ({}) };
  const dismiss = {};
  viewer.ctx.document.getElementById = id => id === 'draft-recovery' ? messages : dismiss;
  const pendingTimers = [];
  viewer.ctx.setTimeout = (callback, delay) => { pendingTimers.push({ callback, delay }); return pendingTimers.length; };
  viewer.draft.opened(chat.id);
  assert.equal(messages.hidden,false);
  assert.equal(pendingTimers[0].delay,6500);
  pendingTimers[0].callback();
  assert.equal(messages.hidden,true);
});

test('quota exhaustion keeps the latest edit in memory and flushes its actual text', async t => {
  const store = new Store(':memory:');
  t.after(() => store.db.close());
  const chat = store.newChat({project_bound:true});
  const engine = new WorkbenchDrafts(store, () => {}, () => 10000);
  const viewer = page(engine,chat);
  await viewer.draft.configureClock();
  viewer.draft.edit(chat.id,'stored old text');
  await viewer.draft.pull(chat.id);
  const warnings=[];
  viewer.ctx.toast=message=>warnings.push(message);
  viewer.ctx.localStorage.setItem=()=>{throw new DOMException('full','QuotaExceededError');};
  viewer.draft.edit(chat.id,'newest text still in memory');
  assert.equal(viewer.draft.text(),'newest text still in memory');
  await viewer.draft.pull(chat.id);
  assert.equal(engine.read(chat.id).text,'newest text still in memory');
  assert.equal(viewer.prompt.value,'newest text still in memory');
  assert.equal(warnings.length,1);
});

test('large drafts use an early save window and their pending record survives a reload', async t => {
  const store = new Store(':memory:');
  t.after(() => store.db.close());
  const chat = store.newChat({project_bound:true});
  const engine = new WorkbenchDrafts(store, () => {}, () => 10000);
  const viewer = page(engine,chat);
  const delays=[];
  viewer.ctx.setTimeout=(_,ms)=>{delays.push(ms);return delays.length;};
  await viewer.draft.configureClock();
  const large = '星'.repeat(25000);
  viewer.ctx.navigator.onLine=false;
  viewer.draft.edit(chat.id,large);
  assert.deepEqual(delays.slice(0,2),[850,220]);
  viewer.ctx.window.dispatchEvent(new Event('pagehide'));
  const again = page(engine,chat,{storage:viewer.ctx.localStorage});
  await again.draft.pull(chat.id);
  assert.equal(engine.read(chat.id).text,large);
  assert.equal(again.prompt.value,large);
});

test('revocation clears the composer and discards an already deferred IME update', async t => {
  const store = new Store(':memory:');
  t.after(() => store.db.close());
  const chat = store.newChat({project_bound:true});
  const engine = new WorkbenchDrafts(store, () => {}, () => 10000);
  const viewer = page(engine,chat);
  viewer.composing(true);
  viewer.prompt.value='old preedit';
  engine.write(chat.id,{clientId:'other',opId:'remote',baseRevision:0,editedAt:10000,text:'deferred'});
  await viewer.draft.pull(chat.id);
  viewer.draft.clear();
  viewer.composing(false);
  assert.equal(viewer.prompt.value,'');
  assert.equal(viewer.ctx.localStorage.getItem('hub-draft-'+chat.id),null);
});

test('pruning old draft operations preserves a durable replay floor', t => {
  const store = new Store(':memory:');
  t.after(() => store.db.close());
  const chat = store.newChat({project_bound:true});
  let now=10000;
  let engine = new WorkbenchDrafts(store, () => {}, () => now);
  for(let index=0;index<1250;index++){
    now++;
    engine.write(chat.id,{clientId:'writer',opId:'edit-'+index,baseRevision:index,editedAt:now,text:'draft '+index});
  }
  const rows = store.db.prepare('SELECT COUNT(*) n FROM workbench_draft_ops').get().n;
  assert.ok(rows<=1040, String(rows));
  assert.equal(store.db.prepare("SELECT 1 FROM workbench_draft_ops WHERE op_id='edit-0'").get(),undefined);
  engine = new WorkbenchDrafts(store, () => {}, () => now);
  assert.equal(engine.write(chat.id,{clientId:'writer',opId:'edit-0',baseRevision:0,editedAt:now+1,text:'obsolete'}).status,'superseded');
  assert.equal(engine.read(chat.id).text,'draft 1249');
});

test('late desktop selection and language requests cannot replace newer settings', t => {
  const store = new Store(':memory:');
  t.after(() => store.db.close());
  const a = store.newChat({project_bound:true}), b = store.newChat({project_bound:true});
  const engine = new WorkbenchDrafts(store, () => {}, () => 10000);
  engine.updateMeta({lastChatId:b.id,stamp:200});
  engine.updateMeta({lastChatId:a.id,stamp:100});
  engine.updateMeta({language:'zh',stamp:300});
  engine.updateMeta({language:'en',stamp:100});
  assert.equal(engine.meta().lastChatId,b.id);
  assert.equal(engine.meta().language,'zh');
});

test('consuming a synced draft from another device does not trim that device’s newer append operation', t => {
  const store = new Store(':memory:');
  t.after(() => store.db.close());
  const chat = store.newChat({project_bound:true});
  const engine = new WorkbenchDrafts(store, () => {}, () => 10000);
  const a = {text:'A',clientId:'desktop',opId:'a',baseRevision:0,editedAt:9999,ordinal:1,appendId:'chain'};
  engine.write(chat.id,a);
  engine.write(chat.id,{...a,text:'AB',opId:'ab',ordinal:2,editedAt:10000});
  engine.consume(chat.id,{...a,baseRevision:1,length:1,source:'phone'});
  assert.equal(engine.read(chat.id).text,'AB');
});

test('a send of a previously synced draft owns appended edits from the sending window', async t => {
  const store=new Store(':memory:');
  t.after(()=>store.db.close());
  const chat=store.newChat({project_bound:true});
  const engine=new WorkbenchDrafts(store,()=>{},()=>10000);
  engine.write(chat.id,{clientId:'desktop',opId:'a',baseRevision:0,editedAt:9999,text:'A'});
  const viewer=page(engine,chat);
  await viewer.draft.configureClock();
  await viewer.draft.pull(chat.id);
  const receipt=viewer.draft.capture(chat.id,'A');
  assert.equal(receipt.clientId,viewer.draft.clientId);
  viewer.draft.edit(chat.id,'AB');
  await viewer.draft.pull(chat.id);
  engine.consume(chat.id,receipt);
  assert.equal(engine.read(chat.id).text,'B');
  assert.equal(viewer.draft.canClear(chat.id,receipt),true);
  viewer.draft.sent(chat.id,receipt,'B',true);
  await viewer.draft.pull(chat.id);
  assert.equal(viewer.prompt.value,'B');
});


test('sending a mirrored draft does not resave it over the other device’s already accepted newer edit', async t => {
  const store = new Store(':memory:');
  t.after(() => store.db.close());
  const chat = store.newChat({project_bound:true});
  const engine = new WorkbenchDrafts(store, () => {}, () => 10000);
  const viewer = page(engine,chat);
  await viewer.draft.configureClock();
  engine.write(chat.id, {clientId:'desktop',opId:'first',baseRevision:0,editedAt:9990,text:'A'});
  await viewer.draft.pull(chat.id);
  engine.write(chat.id, {clientId:'desktop',opId:'newer',baseRevision:1,editedAt:9995,text:'AB'});
  const sent = viewer.draft.capture(chat.id,'A');
  await viewer.draft.pull(chat.id);
  engine.consume(chat.id,sent);
  assert.equal(engine.read(chat.id).text,'AB');
});

test('a late send acknowledgement preserves the original timestamp of the remaining suffix', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const chat = store.newChat({ project_bound: true });
  let time = 10000;
  const drafts = new WorkbenchDrafts(store, () => {}, () => time);
  const desktop = page(drafts, chat, { mobile: false });
  desktop.ctx.performance.now = () => time - 10000;
  await desktop.draft.configureClock();
  desktop.draft.edit(chat.id, 'A');
  const receipt = desktop.draft.capture(chat.id, 'A');
  drafts.consume(chat.id, receipt);
  time += 10;
  desktop.draft.edit(chat.id, 'AB');
  assert.equal(desktop.draft.canClear(chat.id, receipt), true);
  time += 10;
  const phone = drafts.write(chat.id, { text: 'AX', clientId: 'phone', opId: 'phone-edit',
    editedAt: time, baseRevision: drafts.read(chat.id).revision });
  assert.equal(phone.status, 'written');
  time += 2000;
  desktop.draft.sent(chat.id, receipt, 'B', true);
  await desktop.draft.pull(chat.id);
  assert.equal(drafts.read(chat.id).text, 'AX');
  assert.equal(desktop.prompt.value, 'AX');
  const recovery = JSON.parse(desktop.ctx.localStorage.getItem('starport-draft-recovery:' + chat.id));
  assert.equal(recovery[0].text, 'B');
});

test('pruning does not reject a new offline operation from a writer with an old base revision', t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const chat = store.newChat({ project_bound: true });
  let time = 10000;
  let drafts = new WorkbenchDrafts(store, () => {}, () => time);
  const historical = { clientId: 'phone', opId: 'old', ordinal: 1, appendId: 'phone-line',
    text: 'old', editedAt: time, baseRevision: 0 };
  drafts.write(chat.id, historical);
  for (let index = 1; index <= 1050; index++) {
    drafts.write(chat.id, { clientId: 'desktop', opId: 'edit-' + index, ordinal: index, appendId: 'desk-line',
      text: 'desk ' + index, editedAt: ++time, baseRevision: index });
  }
  drafts = new WorkbenchDrafts(store, () => {}, () => time);
  const late = { ...historical, opId: 'offline-new', ordinal: 2, text: 'new offline edit', editedAt: ++time };
  assert.equal(drafts.write(chat.id, late).status, 'written');
  assert.equal(drafts.write(chat.id, { ...historical, editedAt: ++time }).status, 'superseded');
  assert.equal(drafts.read(chat.id).text, late.text);
});

test('an accepted edit displaced by the newer unsent suffix remains recoverable on its authoring device', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const chat = store.newChat({ project_bound: true });
  let time = 10000;
  const drafts = new WorkbenchDrafts(store, () => {}, () => time);
  const desktop = page(drafts, chat, { mobile: false });
  const phone = page(drafts, chat);
  for (const view of [desktop, phone]) {
    view.ctx.performance.now = () => time - 10000;
    await view.draft.configureClock();
  }
  desktop.draft.edit(chat.id, 'A');
  const receipt = desktop.draft.capture(chat.id, 'A');
  drafts.consume(chat.id, receipt);
  await phone.draft.pull(chat.id);
  time += 5;
  phone.draft.edit(chat.id, 'AX');
  time += 5;
  desktop.draft.edit(chat.id, 'AB');
  await phone.draft.pull(chat.id);
  assert.equal(drafts.read(chat.id).text, 'AX');
  time += 2000;
  desktop.draft.sent(chat.id, receipt, 'B', true);
  await desktop.draft.pull(chat.id);
  assert.equal(drafts.read(chat.id).text, 'B');
  await phone.draft.pull(chat.id);
  assert.equal(phone.prompt.value, 'B');
  const saved = phone.ctx.localStorage.getItem('starport-draft-recovery:' + chat.id);
  assert.equal(JSON.parse(saved)?.[0].text, 'AX');
});
