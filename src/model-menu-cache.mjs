import { createHash, randomUUID } from 'node:crypto';
import fs, { linkSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

export const catalogKey = (...parts) => {
  // Older DeepSeek snapshots lack per-channel capabilities or context limits.
  const input = parts[0] === 'deepseek' ? [...parts, 'native-channel-capabilities'] : parts;
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
};

export function watchStamp(files) {
  return files.map(file => {
    try {
      const stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
      return stat ? [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/') : '-';
    } catch (error) {
      return 'error:' + (error.code || 'UNKNOWN');
    }
  }).join('|');
}

const strings = (object, keys) => Object.fromEntries(keys.filter(key => typeof object?.[key] === 'string')
  .map(key => [key, object[key].slice(0, 2000)]));
function effort(value) {
  if (!Array.isArray(value?.choices)) return null;
  return { ...strings(value, ['source', 'defaultLevel']), choices: value.choices.slice(0, 128)
    .filter(choice => typeof choice?.value === 'string').map(choice => strings(choice, ['value','label','description','warning'])) };
}
function rows(models) {
  return models.filter(row => typeof row?.id === 'string' && row.id).slice(0, 2048).map(row => ({
    ...strings(row, ['id','label','provider','resolvedModel','defaultServiceTier']),
    ...(typeof row.supportsFastMode === 'boolean' ? {supportsFastMode:row.supportsFastMode} : {}),
    ...(Object.hasOwn(row,'effort') ? {effort: effort(row.effort)} : {}),
    ...(Number.isSafeInteger(row.contextWindow) && row.contextWindow > 0 ? {contextWindow:row.contextWindow} : {}),
    ...(Array.isArray(row.serviceTiers) ? {serviceTiers: row.serviceTiers.slice(0,64)
      .map(tier => typeof tier === 'string' ? tier : strings(tier,['id','label','name','description']))} : {})
  }));
}
function snapshot(data) {
  if (!['native','configured','manual'].includes(data?.source) || !Array.isArray(data.models) ||
    !/^cli-v2:[a-f0-9]{64}$/.test(data.runtimeId)) return null;
  return { runtimeId: data.runtimeId, source:data.source, models: rows(data.models),
    ...(Array.isArray(data.hiddenModels) ? {hiddenModels:rows(data.hiddenModels)} : {}),
    ...(Object.hasOwn(data,'effort') ? {effort:effort(data.effort)} : {}),
    ...(Array.isArray(data.permissionModes) ? {permissionModes:data.permissionModes.filter(mode=>typeof mode==='string')} : {}) };
}

export function catalogChanged(previous, next) {
  if (!next) return false;
  if (next.runtimeId !== previous?.runtimeId) return true;
  const data = snapshot(next);
  return !!data && JSON.stringify(data) !== JSON.stringify(snapshot(previous));
}

const digest = /^[a-f0-9]{64}$/;
const marker = '{"version":2}';
function validated(raw) {
  const data = snapshot(raw?.data);
  return data && typeof raw.scope === 'string' && digest.test(raw.scope) ? {scope:raw.scope,data} : null;
}

export class ModelMenuCache {
  constructor(dataDir) {
    this.file = join(dataDir, 'model-catalog-cache.json');
    this.directory = join(dataDir, 'model-catalog-cache.d');
    this.disk = new Map();
    this.entries = new Map();
    this.interrupted = new Set();
    this.versions = new Map();
    this.writing = Promise.resolve();
    try {
      const old = JSON.parse(readFileSync(this.file, 'utf8'));
      if (old.version === 1) this.migrate(old.entries);
      this.hasMarker = old.version === 1 || old.version === 2;
    } catch {}
    try {
      for (const file of readdirSync(this.directory)) {
        const key = file.slice(0, -5);
        if (!file.endsWith('.json') || !digest.test(key)) continue;
        try {
          const record = JSON.parse(readFileSync(join(this.directory, file), 'utf8'));
          this.versions.set(key, this.version(record));
          const saved = validated(record);
          if (saved) this.disk.set(key, saved);
          if (record?.pending === true) this.interrupted.add(key);
        } catch {}
      }
    } catch {}
  }
  migrate(entries) {
    mkdirSync(this.directory, {recursive:true});
    for (const [key, raw] of Object.entries(entries || {}).slice(-64)) {
      const saved = validated(raw);
      if (!digest.test(key) || !saved) continue;
      const temp = join(this.directory, randomUUID() + '.tmp');
      try {
        writeFileSync(temp, JSON.stringify(saved), {mode:0o600});
        // A concurrent migration or live write may already own the shard.
        // Linking a complete file publishes it only when that key is absent.
        try { linkSync(temp, this.shard(key)); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      } finally { try { unlinkSync(temp); } catch {} }
    }
    const temp = this.file + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temp, marker, {mode:0o600});
      renameSync(temp, this.file);
    } finally { try { unlinkSync(temp); } catch {} }
  }
  shard(key) { return join(this.directory, key + '.json'); }
  version(record) {
    return record?.owner ? [record.epoch, record.owner, record.pending === true].join(':') : 'legacy:' + catalogKey(record ?? null);
  }
  published(key) {
    let record;
    try { record = JSON.parse(readFileSync(this.shard(key), 'utf8')); }
    catch (error) {
      if (['ENOENT','ENOTDIR'].includes(error.code)) return null;
      if (!(error instanceof SyntaxError)) throw error;
    }
    const saved=validated(record), pending=record?.pending === true, version=this.version(record);
    if (saved) this.disk.set(key, saved);
    else this.disk.delete(key);
    if (pending) this.interrupted.add(key);
    else this.interrupted.delete(key);
    this.versions.set(key, version);
    return {saved, pending, version};
  }
  entry(id, key) {
    if (!this.entries.has(key)) {
      if (this.entries.size >= 64) this.entries.delete(this.entries.keys().next().value);
      this.entries.set(key, {id, data:this.disk.get(key)?.data, catalogVersion:this.versions.get(key), needsProbe:this.interrupted.has(key)});
    }
    return this.entries.get(key);
  }
  invalidate(id) {
    for (const [key, entry] of this.entries) {
      if (entry.id === id) this.entries.set(key, {id, data:this.disk.get(key)?.data, catalogVersion:this.versions.get(key), needsProbe:true});
    }
  }
  withShardLock(key, change) {
    mkdirSync(this.directory, {recursive:true});
    // SQLite's OS-level reserved lock is released on process exit. Keep its
    // pathname stable; unlinking it would give another process a different lock.
    const lock = new DatabaseSync(join(this.directory, key + '.lock.sqlite'));
    try {
      lock.exec('PRAGMA busy_timeout=5000');
      lock.exec('BEGIN IMMEDIATE');
      // A live writer for this exact key cannot own a temporary file while we hold the lock.
      const prefix = key + '.json.';
      for (const name of readdirSync(this.directory)) {
        if (!name.startsWith(prefix) || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.tmp$/i.test(name.slice(prefix.length))) continue;
        try { unlinkSync(join(this.directory, name)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      let record;
      try { record = JSON.parse(readFileSync(this.shard(key), 'utf8')); }
      catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
      return change(record);
    } finally { lock.close(); }
  }
  replace(file, data) {
    const temp = file + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temp, data, {mode:0o600});
      renameSync(temp, file);
    } finally { try { unlinkSync(temp); } catch {} }
  }
  put(key, record) {
    this.replace(this.shard(key), JSON.stringify(record));
    if (!this.hasMarker) {
      this.replace(this.file, marker);
      this.hasMarker = true;
    }
  }
  beginProbe(key, scope, force) {
    try {
      return this.withShardLock(key, record => {
        const previous = validated(record);
        const epoch = Number.isSafeInteger(record?.epoch) && record.epoch >= 0 &&
          record.epoch < Number.MAX_SAFE_INTEGER ? record.epoch + 1 : 1;
        const ticket = {epoch, owner:randomUUID(), scope, force:force || (record?.pending === true && record.force === true)};
        this.put(key, {...ticket, pending:true, data:previous?.data ?? null});
        return ticket;
      });
    } catch (error) {
      // An unwritable optional cache must not prevent a CLI from listing models.
      // Without a ticket this probe cannot publish or revoke any durable state.
      const sqliteCode = error.errcode & 255;
      const unwritable = ['EACCES','EPERM','EROFS','ENOSPC','ENOTDIR'].includes(error.code) ||
        (error.code === 'ERR_SQLITE_ERROR' && [3,8,10,13,14].includes(sqliteCode));
      if (unwritable && !this.disk.has(key)) {
        try { fs.statSync(this.shard(key)); }
        catch (statError) { if (['ENOENT','ENOTDIR'].includes(statError.code)) return; }
      }
      throw error;
    }
  }
  forceProbe(key, ticket) {
    if (!ticket || ticket.force) return;
    this.withShardLock(key, record => {
      if (record?.epoch !== ticket.epoch || record.owner !== ticket.owner || !record.pending) return;
      this.put(key, {...ticket, pending:true, force:true, data:validated(record)?.data ?? null});
      ticket.force = true;
    });
  }
  finishProbe(key, ticket, data) {
    const op = this.writing.then(() => this.withShardLock(key, record => {
      const previous = validated(record);
      const accepted = record?.epoch === ticket.epoch && record.owner === ticket.owner && record.pending === true;
      let saved = previous;
      if (accepted) {
        const safe = snapshot(data);
        saved = safe ? {scope:ticket.scope, data:safe} : record.force ? null : previous;
        this.put(key, {epoch:ticket.epoch, owner:ticket.owner, scope:ticket.scope,
          pending:false, force:false, data:saved?.data ?? null});
      }
      if (saved) this.disk.set(key, saved);
      else this.disk.delete(key);
      if (!accepted && record?.pending) this.interrupted.add(key);
      else this.interrupted.delete(key);
      const pending = !accepted && record?.pending === true;
      const version = this.version(accepted ? {...ticket,pending:false} : record);
      this.versions.set(key, version);
      return {accepted, saved, pending, version};
    }));
    this.writing = op.catch(()=>{});
    return op;
  }
}
