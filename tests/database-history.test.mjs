import test from 'node:test';
import assert from 'node:assert/strict';
import {linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {databaseHistory} from '../src/database-history.mjs';

const when = Date.parse('2026-12-01T00:00:00Z');

function fixture(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'sp-history-fixture-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const dirs = Object.fromEntries(['ollama','opencode','zcode'].map(provider => {
    const dir = join(root, provider);
    mkdirSync(dir);
    return [provider,dir];
  }));
  const paths = {ollama:join(dirs.ollama,'db.sqlite'), opencode:join(dirs.opencode,'opencode.db'), zcode:join(dirs.zcode,'db.sqlite')};
  const options = {ollamaDir:dirs.ollama, opencodeDir:dirs.opencode, zcodeDir:dirs.zcode};
  return {root, dirs, paths, options, history:databaseHistory(options)};
}

function setupOllama(db) {
  db.exec(`CREATE TABLE chats(id TEXT PRIMARY KEY, title TEXT, created_at TIMESTAMP, browser_state TEXT);
    CREATE TABLE messages(id INTEGER PRIMARY KEY, chat_id TEXT, role TEXT, content TEXT, thinking TEXT, stream INTEGER, created_at TIMESTAMP, updated_at TIMESTAMP);
    CREATE TABLE tool_calls(message_id INTEGER, function_arguments TEXT, function_result TEXT);
    CREATE TABLE settings(id INTEGER, api_key TEXT);
    INSERT INTO settings VALUES(1, 'SECRET-FROM-SETTINGS');
    INSERT INTO tool_calls VALUES(2, 'NEVER EXECUTE THIS COMMAND', 'PRIVATE-TOOL-OUTPUT');`);
}

function setupCode(db, zcode = false) {
  db.exec(`CREATE TABLE session(id TEXT PRIMARY KEY, parent_id TEXT, title TEXT, directory TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER
    ${zcode ? ', task_type TEXT NOT NULL DEFAULT \'interactive\', time_deleted INTEGER' : ''});
    CREATE TABLE message(id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT ${zcode ? ', sequence INTEGER' : ''});
    CREATE TABLE part(id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT ${zcode ? ', sequence INTEGER' : ''});`);
}

function codeSession(db, id, title, {parent=null, updated=when, archived=null} = {}) {
  db.prepare('INSERT INTO session(id,parent_id,title,directory,time_created,time_updated,time_archived) VALUES(?,?,?,?,?,?,?)')
    .run(id,parent,title,'workspace/physics',when,updated,archived);
}

function addCodeMessage(db, {session,id,role='user',sequence=null,time=when,data={},parts=[]}, zcode = false) {
  const message = [id,session,time,JSON.stringify({role,...data})];
  if (zcode) message.push(sequence);
  db.prepare(`INSERT INTO message VALUES(${message.map(() => '?').join(',')})`).run(...message);
  for (const part of parts) {
    const record = [part.id,id,part.session ?? session,part.time ?? time,JSON.stringify(part.data)];
    if (zcode) record.push(part.sequence ?? null);
    db.prepare(`INSERT INTO part VALUES(${record.map(() => '?').join(',')})`).run(...record);
  }
}

function assertAbsent(payload, strings) {
  const serialized = JSON.stringify(payload);
  for (const value of strings) assert.ok(!serialized.includes(value), value);
}

test('Ollama lists and previews ordinary desktop messages from a live WAL without writing source files', async t => {
  const {history, options, paths} = fixture(t);
  const db = new DatabaseSync(paths.ollama);
  try {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;');
    setupOllama(db);
    const chat = db.prepare('INSERT INTO chats VALUES(?,?,?,?)');
    chat.run('native-private-ollama','Diskussion','2026-12-01 12:00:00','PRIVATE-BROWSER-STATE');
    chat.run('empty-native','Empty','2026-12-01 12:00:00',null);
    const add = db.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?,?,?)');
    const date = '2026-12-01 12:10:09.125';
    add.run(1,'native-private-ollama','user','Grüße api_key="fixture-credential-value"\n-----BEGIN PRIVATE KEY-----\nPRIVATE-KEY-PAYLOAD\n-----END PRIVATE KEY-----','',0,date,date);
    add.run(2,'native-private-ollama','assistant','<think>PRIVATE-INLINE-REASONING</think>Text.' + 'x'.repeat(7000),'PRIVATE-THINKING',0,date,date);
    add.run(3,'native-private-ollama','tool','PRIVATE-TOOL-MESSAGE','',0,date,date);
    add.run(4,'native-private-ollama','assistant','Public partial <think>PRIVATE-UNCLOSED','',1,date,date);
    const names = ['', '-wal', '-shm'].map(suffix => paths.ollama + suffix);
    const before = names.map(path => readFileSync(path));
    const list = await history.ollama.list({search:'DISKUSSION'});
    assert.equal(list.nextCursor,null);
    const [source] = list.data;
    assert.deepEqual(source,{id:source.id,title:'Diskussion',workspace:'',created:'2026-12-01T12:00:00.000Z',updated:'2026-12-01T12:10:09.125Z'});
    assert.match(source.id,/^[a-f0-9]{64}$/);
    assert.equal((await databaseHistory(options).ollama.list()).data[0].id,source.id);
    assert.deepEqual((await history.ollama.list({exclude:new Set(['native-private-ollama'])})).data,[]);
    assert.deepEqual((await history.ollama.list({exclude:new Set([source.id])})).data,[]);
    const preview = await history.ollama.read(source.id,{preview:true});
    assert.equal(preview.partial,true);
    assert.equal(preview.messages[1].content.length,6000);
    const full = await history.ollama.read(source.id);
    assert.equal(full.messages[0].content,'Grüße api_key=[redacted]\n[redacted]');
    assert.equal(full.messages[1].content.length,7005);
    assert.equal(full.messages[2].content,'Public partial');
    assert.equal(full.messages[2].status,'interrupted');
    assertAbsent([list,full,preview],['PRIVATE-', 'SECRET-', 'NEVER EXECUTE', 'fixture-credential-value', 'native-private-ollama']);
    assert.deepEqual(names.map(path => readFileSync(path)),before);
  } finally { db.close(); }
});

test('OpenCode v1 filters child sessions and untrusted parts and paginates with stable opaque IDs', async t => {
  const {history, paths} = fixture(t);
  const db = new DatabaseSync(paths.opencode);
  setupCode(db);
  for (let i = 0; i < 34; i++) {
    codeSession(db,`native-scan-${i}`,`Case ${i}`);
    addCodeMessage(db,{session:`native-scan-${i}`,id:`message-${i}`,parts:[{id:`part-${i}`,data:{type:'text',text:'User text'}}]});
  }
  codeSession(db,'native-child','Child',{parent:'native-scan-0',updated:when+100});
  addCodeMessage(db,{session:'native-child',id:'child-message',parts:[{id:'child-part',data:{type:'text',text:'PRIVATE-CHILD'}}]});
  codeSession(db,'native-archive','Archive',{archived:when});
  addCodeMessage(db,{session:'native-archive',id:'archive-message',parts:[{id:'archive-part',data:{type:'text',text:'Archived'}}]});
  addCodeMessage(db,{session:'native-scan-0',id:'response',role:'assistant',time:when+100,data:{system:'PRIVATE-SYSTEM'},parts:[
    {id:'visible',data:{type:'text',text:'Answer'}},
    {id:'hidden',data:{type:'reasoning',text:'PRIVATE-REASONING'}},
    {id:'synthetic',data:{type:'text',text:'PRIVATE-SYNTHETIC',synthetic:true}},
    {id:'tool',data:{type:'tool',state:{output:'PRIVATE-TOOL'}}},
    {id:'file',data:{type:'file',url:'file:///PRIVATE-ATTACHMENT'}},
    {id:'wrong',session:'native-child',data:{type:'text',text:'PRIVATE-WRONG-SESSION'}}]});
  db.close();
  const list1 = await history.opencode.list({exclude:new Set(['native-scan-1'])});
  const list2 = await history.opencode.list({cursor:list1.nextCursor,exclude:new Set(['native-scan-1'])});
  assert.equal(list1.data.length,30);
  assert.equal(list2.data.length,3);
  assert.equal(list2.nextCursor,null);
  const rows = [...list1.data,...list2.data];
  assert.equal(new Set(rows.map(row => row.id)).size,33);
  assert.deepEqual(rows.map(row => row.id),rows.map(row => row.id).sort());
  assert.equal((await history.opencode.list({search:'PHYSICS'})).data.length,30);
  assert.equal((await history.opencode.list({archived:true})).data[0].title,'Archive');
  assertAbsent([rows,list1.nextCursor],['native-scan','Child','Archive']);
  await assert.rejects(history.opencode.list({cursor:list1.nextCursor,search:'changed'}),/游标/);
  await assert.rejects(history.zcode.list({cursor:list1.nextCursor}),/游标/);
  await assert.rejects(history.opencode.read('native-scan-0'),/标识/);
  await assert.rejects(history.opencode.read('f'.repeat(64)),/未找到/);
  const read = await history.opencode.read(rows.find(row => row.title === 'Case 0').id);
  assert.deepEqual(read.messages.map(message => message.content),['User text','Answer']);
  assertAbsent(read,['PRIVATE-', 'native-scan', 'response']);
});

test('OpenCode v2 prefers the canonical copy and supports inline and split text parts', async t => {
  const {history, paths} = fixture(t);
  const db = new DatabaseSync(paths.opencode);
  setupCode(db);
  codeSession(db,'same-session','Legacy duplicate');
  addCodeMessage(db,{session:'same-session',id:'duplicate',parts:[{id:'dup',data:{type:'text',text:'DUPLICATE-TEXT'}}]});
  codeSession(db,'legacy','Legacy-only conversation');
  addCodeMessage(db,{session:'legacy',id:'old',parts:[{id:'old-part',data:{type:'text',text:'Legacy text'}}]});
  db.exec(`CREATE TABLE session_v2(id TEXT PRIMARY KEY, parent_id TEXT, title TEXT, directory TEXT, time_created INTEGER, time_updated INTEGER);
    CREATE TABLE session_message(id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, data TEXT);
    CREATE TABLE session_part(message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, data TEXT);`);
  db.prepare('INSERT INTO session_v2 VALUES(?,?,?,?,?,?)').run('same-session',null,'Current conversation','work',when,when+1);
  const msg = db.prepare('INSERT INTO session_message VALUES(?,?,?,?,?,?)');
  msg.run('old-assistant','same-session','assistant',2,when,JSON.stringify({content:[{type:'text',text:'Earlier answer'}, {type:'reasoning',text:'PRIVATE-REASONING'}]}));
  msg.run('new-assistant','same-session','assistant',4,when,JSON.stringify({content:[{type:'text',text:'Inline continuation'}]}));
  msg.run('split-only','same-session','assistant',5,when,JSON.stringify({content:[]}));
  msg.run('user','same-session','user',1,when,JSON.stringify({text:'Original user text',files:[{url:'PRIVATE-ATTACHMENT'}]}));
  msg.run('synthetic','same-session','synthetic',3,when,JSON.stringify({text:'PRIVATE-SYNTHETIC'}));
  const part = db.prepare('INSERT INTO session_part VALUES(?,?,?,?,?)');
  part.run('new-assistant','same-session',2,'text',JSON.stringify({type:'text',text:'Second segment'}));
  part.run('new-assistant','same-session',0,'reasoning',JSON.stringify({type:'reasoning',text:'PRIVATE-THINK'}));
  part.run('new-assistant','same-session',1,'text',JSON.stringify({type:'text',text:'First segment'}));
  part.run('split-only','same-session',0,'text',JSON.stringify({type:'text',text:'Split-only answer'}));
  db.close();
  const {data} = await history.opencode.list();
  assert.deepEqual(data.map(row => row.title),['Current conversation','Legacy-only conversation']);
  const full = await history.opencode.read(data[0].id);
  assert.deepEqual(full.messages.map(message => message.content),['Original user text','Earlier answer','First segment\n\nSecond segment\n\nInline continuation','Split-only answer']);
  assert.equal((await history.opencode.read(data[0].id,{preview:true})).partial,false);
  assertAbsent([full,data],['PRIVATE-', 'DUPLICATE-TEXT', 'same-session']);
});

test('ZCode respects sequence order, skips deleted and child tasks, and caps preview by visible messages', async t => {
  const {history, paths} = fixture(t);
  const db = new DatabaseSync(paths.zcode);
  setupCode(db,true);
  for (const [id,title] of [['main-zcode','ZCode Main'], ['deleted','Deleted'], ['task','Workflow'], ['child','Child']]) {
    codeSession(db,id,title,{parent:id === 'child' ? 'main-zcode' : null});
    addCodeMessage(db,{session:id,id:`message-${id}`,sequence:0,parts:[{id:`part-${id}`,data:{type:'text',text:id}}]},true);
  }
  db.exec(`UPDATE session SET time_deleted=${when} WHERE id='deleted'; UPDATE session SET task_type='workflow_child' WHERE id='task';
    CREATE TABLE local_setting(value TEXT); INSERT INTO local_setting VALUES('PRIVATE-SETTING');
    CREATE TABLE session_entry(data TEXT); INSERT INTO session_entry VALUES('PRIVATE-PROMPT-SNAPSHOT');`);
  for (let i = 14; i >= 1; i--) {
    addCodeMessage(db,{session:'main-zcode',id:`message-${i}`,role:'assistant',sequence:i,time:when-i,parts:[
      {id:`p2-${i}`,sequence:2,data:{type:'text',text:'Second'}},
      {id:`p1-${i}`,sequence:1,data:{type:'text',text:`First ${i}`}}]},true);
  }
  addCodeMessage(db,{session:'main-zcode',id:'hidden-1',data:{semantics:{uiVisibility:'hidden'}},sequence:0,parts:[
    {id:'hidden-part',data:{type:'text',text:'PRIVATE-MODEL-PROMPT'}}]},true);
  addCodeMessage(db,{session:'main-zcode',id:'hidden-2',data:{synthetic:true},sequence:0,parts:[
    {id:'synthetic-part',data:{type:'text',text:'PRIVATE-INJECTED-INPUT'}}]},true);
  db.close();
  const {data} = await history.zcode.list();
  assert.deepEqual(data.map(row => row.title),['ZCode Main']);
  const preview = await history.zcode.read(data[0].id,{preview:true});
  assert.equal(preview.messages.length,12);
  assert.equal(preview.partial,true);
  const full = await history.zcode.read(data[0].id);
  assert.equal(full.messages.length,15);
  assert.equal(full.messages[1].content,'First 1\n\nSecond');
  assert.equal(full.messages.at(-1).content,'First 14\n\nSecond');
  assertAbsent([full,preview],['PRIVATE-']);
  const importedId = data[0].id;
  assert.deepEqual((await history.zcode.list({exclude:new Set(['main-zcode'])})).data,[]);
  assert.equal((await history.zcode.read(importedId)).id,importedId);
});

test('database path errors are deferred to the affected provider and explicit directories take priority', async t => {
  const {options, paths} = fixture(t);
  const db = new DatabaseSync(paths.ollama);
  setupOllama(db);
  db.prepare('INSERT INTO chats VALUES(?,?,?,?)').run('fixture-chat','Available','2026-12-01 00:00:00',null);
  db.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?,?,?)')
    .run(1,'fixture-chat','user','Still available','',0,'2026-12-01 00:00:00',null);
  db.close();

  const previous = {OPENCODE_DB:process.env.OPENCODE_DB, ZCODE_SESSION_DB_PATH:process.env.ZCODE_SESSION_DB_PATH};
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  process.env.OPENCODE_DB = '../outside.db';
  process.env.ZCODE_SESSION_DB_PATH = 'relative.db';
  const history = databaseHistory({ollamaDir:options.ollamaDir});
  for (const provider of ['opencode','zcode']) {
    await assert.rejects(history[provider].list(),/绝对路径/);
    await assert.rejects(history[provider].read('f'.repeat(64)),/绝对路径/);
  }
  const {data:[source]} = await history.ollama.list();
  assert.equal(source.title,'Available');
  assert.equal((await history.ollama.read(source.id)).messages[0].content,'Still available');

  const configured = databaseHistory(options);
  assert.deepEqual(await configured.opencode.list(),{data:[],nextCursor:null});
  assert.deepEqual(await configured.zcode.list(),{data:[],nextCursor:null});
});

test('rejects traversal IDs, directories, database links and linked WAL sidecars', async t => {
  const {history, paths, dirs, options, root} = fixture(t);
  assert.deepEqual(await history.zcode.list(),{data:[],nextCursor:null});
  await assert.rejects(databaseHistory({...options,zcodeDir:'../outside'}).zcode.list(),/绝对路径/);
  await assert.rejects(databaseHistory({...options,zcodeDir:dirs.zcode+'/../zcode'}).zcode.list(),/绝对路径/);
  await assert.rejects(history.zcode.read('../db.sqlite'),/标识/);
  const file = join(root,'linked-source.sqlite');
  const db = new DatabaseSync(file);
  setupCode(db,true);
  db.close();
  const linked = join(root,'junction');
  symlinkSync(dirs.zcode,linked,process.platform === 'win32' ? 'junction' : 'dir');
  linkSync(file,paths.zcode);
  await assert.rejects(history.zcode.list(),/链接/);
  rmSync(paths.zcode);
  const source = new DatabaseSync(paths.zcode);
  setupCode(source,true);
  source.close();
  await assert.rejects(databaseHistory({...options,zcodeDir:linked}).zcode.list(),/链接/);
  linkSync(file,paths.zcode+'-wal');
  await assert.rejects(history.zcode.list(),/链接/);
});

test('rejects oversized sources and rows and handles SQLite schema and journal failures safely', async t => {
  const {history,paths} = fixture(t);
  writeFileSync(paths.ollama,'not-a-database');
  await assert.rejects(history.ollama.list(),/格式/);
  const empty = new DatabaseSync(paths.zcode);
  empty.exec('CREATE TABLE unrelated(secret TEXT)');
  empty.close();
  await assert.rejects(history.zcode.list(),/格式/);

  const db = new DatabaseSync(paths.opencode);
  setupCode(db);
  codeSession(db,'large','Large');
  addCodeMessage(db,{session:'large',id:'large-message',parts:[{id:'large-part',data:{type:'text',text:'x'.repeat(2_000_001)}}]});
  db.close();
  const id = (await history.opencode.list()).data[0].id;
  assert.equal((await history.opencode.read(id,{preview:true})).partial,true);
  await assert.rejects(history.opencode.read(id),/单条消息过长/);
  writeFileSync(paths.opencode+'-journal','pending rollback');
  await assert.rejects(history.opencode.list(),/正在更新/);
  rmSync(paths.opencode+'-journal');
  truncateSync(paths.zcode,512*1024*1024+1);
  await assert.rejects(history.zcode.list(),/512 MB/);
});
