import {createHash} from 'node:crypto';
import {constants, createWriteStream} from 'node:fs';
import {lstat, mkdtemp, open, realpath, rm} from 'node:fs/promises';
import {homedir, tmpdir} from 'node:os';
import {dirname, isAbsolute, join, parse, resolve, sep} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {pipeline} from 'node:stream/promises';

const PAGE = 30;
const MAX_DATABASE = 512n * 1024n * 1024n;
const MAX_ROW = 16 * 1024 * 1024;
const MAX_SCAN = 128 * 1024 * 1024;
const MAX_TEXT = 64 * 1024 * 1024;
const MAX_CHARS = 2_000_000;
const MAX_ROWS = 50_000;
const PREVIEW_COUNT = 12;
const PREVIEW_CHARS = 6000;
const ID = /^[a-f0-9]{64}$/;
const SIDECARS = ['', '-wal', '-journal', '-shm'];
const SQLITE_HEADER = Buffer.from('SQLite format 3\0');
const LABEL = {ollama:'Ollama', opencode:'OpenCode', zcode:'ZCode'};

const changed = () => new Error('历史数据库正在更新，请稍后重试');
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino;
const sameState = (a, b) => a === b || !!(a && b && sameFile(a, b) &&
  a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs);

async function regularFile(path) {
  let stat;
  try { stat = await lstat(path, {bigint:true}); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!stat.isFile() || stat.nlink !== 1n) throw new Error('历史数据库必须是普通文件，不能使用链接');
  return stat;
}

async function checkDirectory(path) {
  const dir = dirname(path);
  const canonical = await realpath(dir);
  const comparable = value => process.platform === 'win32' ? value.toLowerCase() : value;
  if (comparable(dir) !== comparable(canonical)) throw new Error('历史数据库目录不能通过链接访问');
}

async function copyChecked(path, target, expected, header) {
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const before = await file.stat({bigint:true});
    if (!before.isFile() || before.nlink !== 1n || !sameState(before, expected)) throw changed();
    if (header) {
      const magic = Buffer.alloc(header.length);
      const {bytesRead} = await file.read(magic, 0, magic.length, 0);
      if (bytesRead !== magic.length || !magic.equals(header)) throw new Error('历史数据库格式无法识别');
    }
    await pipeline(file.createReadStream({autoClose:false, end:Number(before.size - 1n)}),
      createWriteStream(target, {flags:'wx', mode:0o600}));
    if (!sameState(await file.stat({bigint:true}), before)) throw changed();
  } finally { await file.close(); }
}

// Read-only SQLite can still write WAL shared memory. Open only a private snapshot,
// with a new SHM file. Refuse a hot rollback journal or a source changed during copy.
async function withSnapshot(path, work) {
  if (!path) return null;
  let directory;
  try {
    try { await checkDirectory(path); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    const main = await regularFile(path);
    if (!main) return null;
    const [, wal, journal, shm] = await Promise.all(SIDECARS.map(suffix => regularFile(path + suffix)));
    if (journal?.size) throw changed();
    if (main.size + (wal?.size ?? 0n) + (shm?.size ?? 0n) > MAX_DATABASE) {
      throw new Error('历史数据库超过 512 MB，无法安全读取');
    }
    directory = await mkdtemp(join(tmpdir(), 'starport-db-history-'));
    const target = join(directory, 'history.sqlite');
    await copyChecked(path, target, main, SQLITE_HEADER);
    if (wal?.size) await copyChecked(path + '-wal', target + '-wal', wal);
    await checkDirectory(path);
    const after = await Promise.all(SIDECARS.map(suffix => regularFile(path + suffix)));
    if (![main, wal, journal].every((before, index) => sameState(before, after[index]))) throw changed();

    const db = new DatabaseSync(target, {readOnly:true, allowExtension:false});
    try {
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY');
      return work(db);
    } finally { db.close(); }
  } catch (error) {
    if (error.code?.startsWith('ERR_SQLITE')) throw new Error('历史数据库损坏或格式无法识别');
    if (error.code === 'ENOENT' || error.code === 'ELOOP') throw changed();
    if (error.code) throw new Error('无法读取本机历史数据库');
    throw error;
  } finally {
    if (directory) await rm(directory, {recursive:true, force:true, maxRetries:2});
  }
}

function localPath(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || /\0/.test(path) ||
      path.split(/[\\/]/).includes('..') || parse(path).root.startsWith('\\\\') ||
      (process.platform === 'win32' && path.slice(2).includes(':'))) {
    throw new Error('历史数据库必须使用本机绝对路径');
  }
  return resolve(path);
}

function timestamp(value) {
  const time = typeof value === 'number' ? value : typeof value === 'string'
    ? Date.parse(value.replace(/^(\d{4}-\d\d-\d\d) (\d\d:)/, '$1T$2') +
        (/^\d{4}-\d\d-\d\d[ T][\d:.]+$/.test(value) ? 'Z' : '')) : NaN;
  return Number.isSafeInteger(time) && time >= 0 && time <= 253402300799999 ? time : null;
}

function redact(text) {
  return text
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted]')
    .replace(/\b(?:sk-(?:ant-|proj-)?[\w-]{16,}|gh[pousr]_[\w]{20,}|github_pat_[\w]{20,}|xox[baprs]-[\w-]{10,}|(?:AKIA|ASIA)[A-Z0-9]{16})\b/g, '[redacted]')
    .replace(/(\bauthorization["']?\s*[:=]\s*["']?(?:bearer|basic)\s+)[\w.+/=-]+/gi, '$1[redacted]')
    .replace(/(\bbearer[ \t]+)[\w.+/=-]{16,}/gi, '$1[redacted]')
    .replace(/(\b(?:[\w-]*[_-])?(?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|password|secret)["']?[ \t]*[:=][ \t]*)(?:"[^"\r\n]+"|'[^'\r\n]+'|[^\s,;"'`]+)/gi, '$1[redacted]')
    .replace(/(\b[a-z][a-z\d+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi, '$1[redacted]@');
}

function visibleText(text, role) {
  if (typeof text !== 'string') return '';
  if (role === 'assistant') {
    text = text.replace(/<(think|thinking|reasoning)(?:\s[^>]*)?>[\s\S]*?(?:<\/\1\s*>|$)/gi, '');
  }
  return redact(text).trim();
}

function schemaColumns(db) {
  const tables = new Set(db.prepare("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table'").all().map(row => row.name));
  return (table, required) => {
    if (!tables.has(table)) return null;
    const result = new Set(db.prepare(`PRAGMA main.table_info(${table})`).all().map(row => row.name));
    return required.every(name => result.has(name)) ? result : null;
  };
}

const bounded = column => `CASE WHEN length(CAST(${column} AS BLOB)) <= ${MAX_ROW} THEN ${column} END`;
const textPart = column => `CASE WHEN length(CAST(${column} AS BLOB)) > ${MAX_ROW} THEN 1
  WHEN json_valid(${column}) THEN json_extract(${column}, '$.type') = 'text' END`;

function ollamaSchema(columns) {
  // ollama/ollama: app/store/database.go
  if (!columns('chats', ['id','title','created_at'])) return [];
  const messages = columns('messages', ['id','chat_id','role','content','created_at']);
  if (!messages) return [];
  const updated = messages.has('updated_at') ? 'updated_at' : 'created_at';
  return [{kind:'ollama', sessions:`
    SELECT c.id AS native, substr(c.title,1,1200) AS title, '' AS workspace,
      history_time(c.created_at) AS created,
      (SELECT max(history_time(m.${updated})) FROM messages m WHERE m.chat_id=c.id AND m.role IN ('user','assistant')) AS updated,
      0 AS archived, 'ollama' AS kind
    FROM chats c WHERE EXISTS (SELECT 1 FROM messages m WHERE m.chat_id=c.id AND m.role IN ('user','assistant') AND m.content <> '')`,
    messages:`SELECT role, created_at AS time, ${bounded('content')} AS data, ${messages.has('stream') ? 'stream' : '0'} AS streaming
      FROM messages WHERE chat_id=? AND role IN ('user','assistant') ORDER BY id`}];
}

const sequenceOrder = (columns, tie) => columns.has('sequence')
  ? `sequence IS NULL, sequence, time_created, ${tie}` : `time_created, ${tie}`;

function sessionSelect(columns, kind, table, messageTable, extra = '') {
  const archived = columns.has('time_archived') ? 's.time_archived IS NOT NULL' : '0';
  const deleted = columns.has('time_deleted') ? 'AND s.time_deleted IS NULL' : '';
  const interactive = columns.has('task_type') ? "AND s.task_type = 'interactive'" : '';
  return `SELECT s.id AS native, substr(s.title,1,1200) AS title, substr(s.directory,1,4096) AS workspace,
    history_time(s.time_created) AS created, history_time(s.time_updated) AS updated,
    ${archived} AS archived, '${kind}' AS kind FROM ${table} s
    WHERE (s.parent_id IS NULL OR s.parent_id='') ${deleted} ${interactive} ${extra}
      AND EXISTS (SELECT 1 FROM ${messageTable} m WHERE m.session_id=s.id)`;
}

function codeSchemas(provider, columns) {
  // OpenCode's legacy migrations and current packages/core/src/session/sql.ts.
  // ZCode: apps/zcode-cli/packages/adapters/src/storage/session-store/schema.baseline.sql.
  const sessionFields = ['id','parent_id','title','directory','time_created','time_updated'];
  const messageFields = ['id','session_id','time_created','data'];
  const v2 = provider === 'opencode' && columns('session_v2', sessionFields) &&
    columns('session_message', [...messageFields, 'type','seq']);
  const result = [];
  const session = columns('session', provider === 'zcode'
    ? [...sessionFields, 'task_type','time_deleted'] : sessionFields);
  const legacyMessages = columns('message', messageFields);
  const legacyParts = columns('part', [...messageFields,'message_id']);
  if (session && legacyMessages && legacyParts) {
    const legacy = provider === 'zcode' ? 'zcode' : 'opencode1';
    result.push({kind:legacy, sessions:sessionSelect(session, legacy, 'session', 'message', v2
      ? 'AND NOT EXISTS (SELECT 1 FROM session_v2 current WHERE current.id=s.id)' : ''),
    messages:`SELECT id, time_created AS time, ${bounded('data')} AS data FROM message
      WHERE session_id=? ORDER BY ${sequenceOrder(legacyMessages, provider === 'zcode' ? 'rowid' : 'id')}`,
    parts:`SELECT ${bounded('data')} AS data FROM part WHERE session_id=? AND message_id=? AND ${textPart('data')}
      ORDER BY ${sequenceOrder(legacyParts, 'id')}`});
  }
  if (v2) {
    const split = columns('session_part', ['message_id','session_id','ordinal','type','data']);
    result.push({kind:'opencode2', sessions:sessionSelect(columns('session_v2', sessionFields), 'opencode2', 'session_v2', 'session_message'),
      messages:`SELECT id, type AS role, time_created AS time, ${bounded('data')} AS data FROM session_message
        WHERE session_id=? AND type IN ('user','assistant') ORDER BY seq, id`,
      parts:split ? `SELECT ${bounded('data')} AS data FROM session_part
        WHERE session_id=? AND message_id=? AND type='text' ORDER BY ordinal` : null});
  }
  return result;
}

function schemasFor(db, provider) {
  const columns = schemaColumns(db);
  const schemas = provider === 'ollama' ? ollamaSchema(columns) : codeSchemas(provider, columns);
  if (!schemas.length) throw new Error(`${LABEL[provider]} 历史数据库格式不受支持`);
  return schemas;
}

function opaqueId(provider, native) {
  return createHash('sha256').update(`${provider}\0${native}`).digest('hex');
}

function rowsQuery(db, provider, schemas) {
  db.function('history_id', {deterministic:true}, native => opaqueId(provider, native));
  db.function('history_time', {deterministic:true}, timestamp);
  return `WITH native_rows AS (${schemas.map(schema => schema.sessions).join(' UNION ALL ')}),
    rows AS (SELECT *, history_id(native) AS id, coalesce(updated, created, 0) AS sort_time FROM native_rows
      WHERE typeof(native)='text' AND length(CAST(native AS BLOB)) BETWEEN 1 AND 512)`;
}

function summary(provider, row) {
  const created = new Date(row.created ?? row.sort_time).toISOString();
  return {id:row.id, title:visibleText(row.title).slice(0,300) || `${LABEL[provider]} 对话`,
    workspace:visibleText(row.workspace), created, updated:new Date(row.sort_time).toISOString()};
}

function pageCursor(cursor, provider, search, archived) {
  if (cursor === null) return [Number.MAX_SAFE_INTEGER, ''];
  try {
    if (typeof cursor !== 'string' || !/^[A-Za-z0-9_-]{1,4000}$/.test(cursor)) throw new Error();
    const [key, term, archive, time, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString());
    if (key === provider && term === search && archive === archived && timestamp(time) !== null && typeof id === 'string' && ID.test(id)) return [time, id];
  } catch { /* Invalid cursors never affect the query. */ }
  throw new Error('历史分页游标无效');
}

function hidden(data) {
  return data.synthetic || data.ignored || data.hidden || data.summary === true || data.visibility === 'model-only' ||
    data.visibility === 'hidden' || data.semantics?.uiVisibility === 'hidden';
}

function parseData(raw) {
  let data;
  try { data = JSON.parse(raw); } catch { /* Report a local format error without including the payload. */ }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('历史消息格式无法识别');
  return data;
}

function readMessages(db, schema, row, source, provider, preview) {
  let scanned = 0;
  let bytes = 0;
  let count = 0;
  let partial = false;
  const messages = [];
  const parts = schema.parts && db.prepare(`${schema.parts} LIMIT ${MAX_ROWS + 1}`);
  const payload = raw => {
    if (typeof raw !== 'string') throw new Error('历史消息字段超长或格式无法识别');
    scanned += Buffer.byteLength(raw);
    if (++count > MAX_ROWS || scanned > MAX_SCAN) throw new Error('历史记录过大，无法一次读取');
    return raw;
  };
  for (const item of db.prepare(`${schema.messages} LIMIT ${MAX_ROWS + 1}`).iterate(row.native)) {
    const raw = payload(item.data);
    const data = provider === 'ollama' ? {} : parseData(raw);
    const role = item.role ?? data.role;
    if (!['user','assistant'].includes(role) || hidden(data)) continue;
    let content;
    if (provider === 'ollama') content = visibleText(raw, role);
    else if (schema.kind === 'opencode2' && role === 'user') content = visibleText(data.text, role);
    else {
      const inline = schema.kind === 'opencode2' && Array.isArray(data.content) ? data.content : [];
      const text = part => part?.type === 'text' && !hidden(part) ? visibleText(part.text, role) : '';
      const chunks = parts ? Array.from(parts.iterate(row.native, item.id), part => text(parseData(payload(part.data)))) : [];
      // An older OpenCode may append inline text after previously split parts.
      content = chunks.concat(inline.map(text)).filter(Boolean).join('\n\n');
    }
    if (!content) continue;
    if (preview && messages.length === PREVIEW_COUNT) { partial = true; break; }
    if (preview && content.length > PREVIEW_CHARS) { content = content.slice(0, PREVIEW_CHARS); partial = true; }
    if (content.length > MAX_CHARS) throw new Error('单条消息过长，无法完整导入');
    bytes += Buffer.byteLength(content);
    if (bytes > MAX_TEXT) throw new Error('对话文字超过 64 MB，无法一次导入');
    const status = role === 'assistant' && data.error ? 'error'
      : role === 'assistant' && item.streaming ? 'interrupted' : 'complete';
    const time = timestamp(item.time);
    messages.push({role, content, status, created:time === null ? source.created : new Date(time).toISOString(),
      details:{source:{provider}}});
  }
  if (!messages.length) throw new Error('这段对话没有可导入的用户或助手消息');
  return {...source, messages, ...(preview ? {partial} : {})};
}

function adapter(provider, resolvePath) {
  return {
    async list({cursor = null, search = '', exclude = new Set(), archived = false} = {}) {
      if (typeof search !== 'string' || search.length > 300 || typeof archived !== 'boolean') throw new Error('历史搜索条件无效');
      const query = search.trim().toLowerCase();
      const [time, id] = pageCursor(cursor, provider, query, archived);
      return await withSnapshot(resolvePath(), db => {
        const sql = rowsQuery(db, provider, schemasFor(db, provider));
        db.function('history_excluded', native => Number(exclude.size > 0 &&
          (exclude.has(native) || exclude.has(opaqueId(provider, native)))));
        db.function('history_matches', (title, workspace) => Number(!query ||
          [title, workspace].some(value => visibleText(value).toLowerCase().includes(query))));
        const rows = db.prepare(`${sql} SELECT * FROM rows WHERE archived=? AND NOT history_excluded(native)
          AND (sort_time < ? OR (sort_time = ? AND id > ?)) AND history_matches(title,workspace)
          ORDER BY sort_time DESC, id LIMIT ${PAGE + 1}`).all(Number(archived), time, time, id);
        const last = rows[PAGE - 1];
        return {data:rows.slice(0,PAGE).map(row => summary(provider,row)), nextCursor:rows.length > PAGE
          ? Buffer.from(JSON.stringify([provider,query,archived,last.sort_time,last.id])).toString('base64url') : null};
      }) ?? {data:[], nextCursor:null};
    },
    async read(id, {preview = false} = {}) {
      if (typeof id !== 'string' || !ID.test(id)) throw new Error('对话标识无效');
      const result = await withSnapshot(resolvePath(), db => {
        const schemas = schemasFor(db, provider);
        const sql = rowsQuery(db, provider, schemas);
        const row = db.prepare(`${sql} SELECT * FROM rows WHERE id=?`).get(id);
        return row && readMessages(db, schemas.find(schema => schema.kind === row.kind), row, summary(provider,row), provider, preview);
      });
      if (!result) throw new Error('未找到本机历史对话');
      return result;
    }
  };
}

// Paths refer to the database directories, not the CLI working directories.
// Explicit directory overrides always take priority over the process environment.
export function databaseHistory({ollamaDir, opencodeDir, zcodeDir} = {}) {
  const home = homedir();
  const {LOCALAPPDATA, XDG_DATA_HOME, OPENCODE_DB, ZCODE_SESSION_DB_PATH} = process.env;
  return {
    ollama:adapter('ollama', () => {
      const defaultDir = process.platform === 'win32' ? join(LOCALAPPDATA || join(home,'AppData','Local'),'Ollama')
        : process.platform === 'darwin' ? join(home,'Library','Application Support','Ollama') : null;
      const dir = ollamaDir === undefined ? defaultDir : localPath(ollamaDir);
      return dir && localPath(join(dir,'db.sqlite'));
    }),
    opencode:adapter('opencode', () => {
      const override = opencodeDir === undefined ? OPENCODE_DB : '';
      if (override === ':memory:') return null;
      if (override && isAbsolute(override)) return localPath(override);
      const dir = opencodeDir === undefined ? join(XDG_DATA_HOME || join(home,'.local','share'),'opencode') : localPath(opencodeDir);
      return localPath(override ? dir + sep + override : join(dir,'opencode.db'));
    }),
    zcode:adapter('zcode', () => {
      if (zcodeDir === undefined && ZCODE_SESSION_DB_PATH) return localPath(ZCODE_SESSION_DB_PATH);
      const dir = zcodeDir === undefined ? join(home,'.zcode','cli','db') : localPath(zcodeDir);
      return localPath(join(dir,'db.sqlite'));
    })
  };
}
