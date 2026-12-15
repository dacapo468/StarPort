import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { withTx } from '../intimacy.mjs';

const retiredId = 'default_ollama';
const marker = 'workflows.defaultOllamaRetiredV1';
const avatar = 'ollama.png';
const legacyHash = '06fb85e418f14ef329bed75404f14aeb30eb42a814e2d6df0cb6367f1a82212c';

export function ollamaAvatarKind(directory) {
  try {
    const bytes = readFileSync(join(directory, avatar));
    return createHash('sha256').update(bytes).digest('hex') === legacyHash ? 'builtin' : 'custom';
  } catch (error) {
    if (error.code === 'ENOENT') return 'missing';
    throw error;
  }
}

function factoryRecord(data) {
  const defaults = { name: 'Ollama', provider: 'ollama', access: 'workspace', gearVersion: 2,
    avatar: '🦙', builtinKey: retiredId, avatarImage: avatar };
  const emptyFields = ['role', 'persona', 'model', 'effort', 'service', 'worldChatProfileId', 'worldChatEffort'];
  if (data.name !== defaults.name || data.provider !== defaults.provider) return false;
  return Object.entries(data).every(([key, value]) => {
    if (key === 'options' || key === 'bondPack') return value == null ||
      (typeof value === 'object' && !Object.keys(value).length);
    if (key === 'gears') return value == null || (Array.isArray(value) && (value.length === 0 ||
      (value.length === 1 && value[0]?.id === 'default' && value[0].name === '默认档' &&
        Object.entries(value[0]).every(([k, v]) => k === 'name' || k === 'id' ||
          (k === 'provider' ? v === 'ollama' : ['model','service','effort'].includes(k) && !v)))));
    if (emptyFields.includes(key)) return !value;
    return (Object.hasOwn(defaults, key) && value === defaults[key]) || (['avatar','avatarImage','builtinKey'].includes(key) && !value);
  });
}

export function hasCompanionHistory(db, tables, id) {
  const tea = tables.has('companion_bonds') && db.prepare("SELECT 1 FROM pragma_table_info('companion_bonds') WHERE name='pending_claude_tea'").get();
  const progressed = ['points<>0', 'level>1', 'co_work_count<>0', 'interaction_count<>0',
    'presence_minutes<>0', 'minigame_count<>0', 'archived_at IS NOT NULL'];
  if (tea) progressed.push('pending_claude_tea<>0');
  const checks = {
    room_members: "companion_id=:id AND coalesce(member_config,'{}') NOT IN ('{}','null')",
    companion_desks: 'companion_id=:id', companion_isolated_desks: 'companion_id=:id',
    prediction_scores: 'companion_id=:id', knowledge_folders: "scope='companion' AND owner=:id",
    workflow_mounts: 'EXISTS (SELECT 1 FROM json_tree(data) WHERE atom=:id OR key=:id)',
    collaboration_mounts: 'EXISTS (SELECT 1 FROM json_tree(data) WHERE atom=:id OR key=:id)',
    last_collab_seats: 'EXISTS (SELECT 1 FROM json_each(data,\'$.assignments\') WHERE value=:id)',
    companion_bonds: 'companion_id=:id AND (' + progressed.join(' OR ') + ')',
    companion_bond_daily: 'companion_id=:id AND total_points>0',
    companion_presence_state: 'companion_id=:id AND (accumulated_ms>0 OR settled_seq>0)',
    companion_bond_unlocks: 'companion_id=:id', companion_bond_events: 'companion_id=:id',
    companion_bond_discoveries: 'companion_id=:id', request_receipts: 'companion_id=:id',
    companion_bond_pending: "companion_id=:id AND payload NOT IN ('{}','null','')",
    companion_interaction_receipts: "companion_id=:id AND response_json NOT IN ('{}','null','')",
  };
  return Object.entries(checks).some(([table, where]) => tables.has(table) &&
    db.prepare('SELECT 1 FROM ' + table + ' WHERE ' + where + ' LIMIT 1').get({id}));
}

function cleanLayout(layout, ids) {
  const matches = key => ids.has(key) || (typeof key === 'string' && key.startsWith('comp:') && ids.has(key.slice(5)));
  if (Array.isArray(layout?.residents)) {
    layout.residents = layout.residents.filter(r => !matches(r?.id) && !matches(r?.companionId));
    for (const r of layout.residents) if (matches(r?.pairPartnerId)) {
      delete r.pairPartnerId;
      delete r.pairRole;
    }
  }
  for (const item of layout?.items || []) {
    if (Array.isArray(item.companionIds)) item.companionIds = item.companionIds.filter(key => !matches(key));
    if (matches(item.companionId)) item.companionId = item.companionIds?.[0] || null;
  }
}

function cleanTemplate(template, ids) {
  if (!template) return;
  const slots = new Set(ids);
  for (const member of template.members || []) if (member.slotId && ids.has(member.companionId)) slots.add(member.slotId);
  if (Array.isArray(template.members)) template.members = template.members.filter(m => !slots.has(m.slotId) && !ids.has(m.companionId));
  cleanLayout(template.layout, slots);
  for (const [caller, callees] of Object.entries(template.calls || {})) {
    if (slots.has(caller)) delete template.calls[caller];
    else if (Array.isArray(callees)) template.calls[caller] = callees.filter(c => !slots.has(c));
  }
  for (const workflow of template.workflows || []) for (const [key, value] of Object.entries(workflow.assignments || {})) {
    if (slots.has(value)) workflow.assignments[key] = null;
  }
}

export function retireDefaultOllama(db, dataDir) {
  const setting = db.prepare('SELECT value FROM settings WHERE key=?');
  if (setting.get(marker)?.value === 'true') return;
  withTx(db, () => {
    if (setting.get(marker)?.value === 'true') return;
    const get = key => JSON.parse(setting.get(key)?.value ?? 'null');
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
    const customAvatar = ollamaAvatarKind(join(dataDir, 'world', 'companion-avatars')) === 'custom';
    const maps = ['world.avatarBindings', 'world.portraitBindings', 'workflows.workbenchConfigs', 'world.companionBehaviors'];
    const removed = new Set([retiredId]);
    for (const {id, data} of db.prepare("SELECT id,data FROM companions WHERE id=? OR json_extract(data,'$.builtinKey')=?").all(retiredId, retiredId)) {
      const record = JSON.parse(data);
      if (!factoryRecord(record) || (customAvatar && record.avatarImage === avatar) ||
          maps.some(key => Object.keys(get(key)?.[id] || {}).length) || hasCompanionHistory(db, tables, id)) {
        removed.delete(id);
        delete record.builtinKey;
        db.prepare('UPDATE companions SET data=? WHERE id=?').run(JSON.stringify(record), id);
        continue;
      }
      removed.add(id);
      for (const table of ['room_members','companion_presence_leases','companion_presence_state','companion_bond_pending',
        'companion_interaction_receipts','companion_bond_daily','companion_bonds','companions']) {
        if (tables.has(table)) db.prepare('DELETE FROM ' + table + ' WHERE ' + (table === 'companions' ? 'id' : 'companion_id') + '=?').run(id);
      }
    }
    for (const key of [...maps, 'world.sceneLayout','world.activatedCompanions','world.welcomedCompanions',
      'world.deletedDefaultCompanions','world.chatCompanions','templates.rooms','templates.builtinDefaultRoom']) {
      let value = get(key);
      if (!value) continue;
      const before = JSON.stringify(value);
      if (key === 'world.sceneLayout') cleanLayout(value,removed);
      else if (key.startsWith('templates.')) (Array.isArray(value) ? value : [value]).forEach(t => cleanTemplate(t, removed));
      else if (Array.isArray(value)) value = value.filter(id => !removed.has(id));
      else if (key === 'world.chatCompanions') {
        for (const [chat, id] of Object.entries(value)) if (removed.has(id)) delete value[chat];
      } else for (const id of removed) delete value[id];
      if (!customAvatar) {
        const clearAvatar = record => { if (record?.avatarImage === avatar) record.avatarImage = ''; };
        const clearLayoutAvatars = layout => layout?.residents?.forEach(clearAvatar);
        if (key === 'workflows.workbenchConfigs') Object.values(value).forEach(clearAvatar);
        if (key === 'world.sceneLayout') clearLayoutAvatars(value);
        if (key.startsWith('templates.')) for (const template of Array.isArray(value) ? value : [value]) {
          template?.members?.forEach(member => clearAvatar(member.config));
          clearLayoutAvatars(template?.layout);
        }
      }
      if (before !== JSON.stringify(value)) db.prepare('UPDATE settings SET value=? WHERE key=?').run(JSON.stringify(value), key);
    }
    if (!customAvatar) {
      db.prepare("UPDATE companions SET data=json_set(data,'$.avatarImage','') WHERE json_extract(data,'$.avatarImage')=?").run(avatar);
      db.prepare("UPDATE room_members SET member_config=json_set(member_config,'$.avatarImage','') WHERE json_valid(member_config) AND json_extract(member_config,'$.avatarImage')=?").run(avatar);
    }
    db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,'true')").run(marker);
  });
}
