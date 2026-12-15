import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, unlinkSync } from 'node:fs';
import { OFFICIAL_CHART_ID as officialRhythmChartId, OFFICIAL_CHART_IDS, MIN_BOND_PLAY_MS, MIN_BOND_NOTES, parseRhythmChart, rhythmChartBondReason } from '../public/world/rhythm/chart.js';
import { stableCompanionIdentity } from '../public/world/catalog.js';
import { BOND_LEVELS, BOND_ACTION_LEVELS, BOND_DISCOVERIES, MEMORY_PHASES, MEMORY_WEATHER, memoryBase, canCollectMemory, resolvePersonality, resolveCallUser, companionKeepsakes, keepsakeKind } from '../public/world/engine/bond-pack.js';
import { isRainyCoastalNight } from '../public/world/engine/planet-cities.js';
import { writeMemorySnapshot } from './bond-assets.mjs';
import { bondDailyTable, dailyCap, intimacySchema, maxBondPoints } from './intimacy-schema.mjs';

const dailySources = ['cowork', 'presence', 'interaction', 'minigame'];
// Preserve the numeric bucket limits exposed to older API clients.
const bucketLimits = Object.fromEntries(dailySources.map(source => [source, dailyCap]));
const presenceLeaseMs = 95_000;
const presenceAwardMs = 300_000;
const actions = { pat: [5, 60_000], greet: [3, 300_000], nudge: [2, 120_000],
  tietie: [5, 120_000, BOND_ACTION_LEVELS.tietie] };
const lightChatAward = [1, 90_000];
const catalogSetting = 'intimacy.keepsakeCatalogVersion';
const busySetting = 'intimacy.busySnapshot';
const initialBusy = { busyCompanionIds: [], busyVersion: 0 };
const idPattern = /^[\w-]{1,120}$/;
const officialGames = new Set(['starport-rhythm', 'starport-arena', 'starport-dungeon']);
const community = Object.freeze({ ok: true, eligible: false, reason: 'community_cartridge_excluded', appliedDelta: 0 });
const rhythmGameId = 'starport-rhythm';
const arenaGameId = 'starport-arena';
const arenaCharts = new Set(['arena-relaxed', 'arena-spirited']);
const rhythmCharts = new Map(Object.entries(OFFICIAL_CHART_IDS).map(([lanes, id]) => [id, Number(lanes)]));
const minigameRunLifetimeMs = 15 * 60_000;
const minigameTotalLifetimeMs = 2 * 60 * 60_000;
const minigameReceiptLifetimeMs = 60 * 60_000;
const maxLiveMinigames = 128;
const maxMinigameReceipts = 512;
const minimumPlayMs = MIN_BOND_PLAY_MS;
const minimumNotesHit = MIN_BOND_NOTES;
const clientClockToleranceMs = 1500;
const minigameFields = {
  begin: ['gameId', 'chartId', 'cartridgeType', 'companionId', 'roomId', 'clientSessionKey', 'paused'],
  pause: ['sessionId', 'edgeSeq'], resume: ['sessionId', 'edgeSeq', 'attempt'],
  cancel: ['sessionId', 'clientSessionKey', 'roomId', 'companionId', 'gameId', 'chartId', 'cartridgeType', 'paused'],
  settle: ['sessionId', 'gameId', 'chartId', 'cartridgeType', 'activePlayMs', 'notesHit', 'completed'],
};
const arenaSettleFields = ['sessionId', 'gameId', 'chartId', 'cartridgeType', 'activePlayMs', 'actionsHit', 'completed', 'outcome'];
const officialChart = ({ gameId, chartId, cartridgeType }) => cartridgeType === 'official' &&
  (gameId === rhythmGameId && rhythmCharts.has(chartId) || gameId === arenaGameId && arenaCharts.has(chartId));
const localRhythmChart = ({ gameId, chartId, cartridgeType }) => cartridgeType === 'local' &&
  gameId === rhythmGameId && typeof chartId === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(chartId);
const eligibleChart = input => officialChart(input) || localRhythmChart(input);
const sameChart = (session, input) => session.gameId === input.gameId && session.chartId === input.chartId &&
  session.cartridgeType === input.cartridgeType;
const noAward = reason => ({ ok: true, appliedDelta: 0, reason });
const error = (message, status = 400) => Object.assign(new Error(message), { status });
const defaultKeys = 'chatgpt gemini claude deepseek kimi glm qwen grok codebuddy minimax'.split(' ');
let savepoint = 0;
const officialRhythmCharts = new Map();

const minigameRunMs = ({ activeSince }, now) => now - (activeSince ?? now);
const minigameRunExpired = (session, now) => minigameRunMs(session, now) >= minigameRunLifetimeMs;
const expiredMinigame = () => ({ ...noAward('session_expired'), eligible: false });

function loadOfficialRhythmChart(id) {
  if (!rhythmCharts.has(id)) throw error('内置谱面不可用', 503);
  if (!officialRhythmCharts.has(id)) {
    let chart;
    try {
      chart = parseRhythmChart(readFileSync(new URL('../public/world/rhythm/' + id + '.json', import.meta.url), 'utf8'));
    } catch { throw error('内置谱面不可用', 503); }
    if (chart.id !== id || chart.laneCount !== rhythmCharts.get(id) ||
        chart.notes.length < minimumNotesHit) throw error('内置谱面不可用', 503);
    officialRhythmCharts.set(id, {
      durationMs: chart.durationMs, noteEnds: chart.notes.map(note => note.timeMs + note.holdMs),
    });
  }
  return officialRhythmCharts.get(id);
}

export function withTx(db, fn) {
  const nested = db.isTransaction;
  const name = 'intimacy_' + ++savepoint;
  db.exec(nested ? 'SAVEPOINT ' + name : 'BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec(nested ? 'RELEASE ' + name : 'COMMIT');
    return result;
  } catch (err) {
    if (db.isTransaction) db.exec(nested ? 'ROLLBACK TO ' + name + '; RELEASE ' + name : 'ROLLBACK');
    throw err;
  }
}

export function localDay(date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(x => String(x).padStart(2, '0')).join('-');
}

function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])]));
  }
  return value;
}

export class Intimacy {
  constructor({ store, dataDir, broadcast = () => {}, now = Date.now, monotonic = () => performance.now() }) {
    Object.assign(this, { store, dataDir, db: store.db, broadcast, now, monotonic });
    this.requests = new Map();
    this.sessions = new Map();
    this.worldMinigames = new Map();
    this.worldMinigameReceipts = new Map();
    this.unsaved = new Map();
    this.db.exec(intimacySchema);
    const addColumns = (table, columns) => {
      const existing = new Set(this.db.prepare('PRAGMA table_info(' + table + ')').all().map(row => row.name));
      for (const [name, type] of Object.entries(columns)) {
        if (!existing.has(name)) this.db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + name + ' ' + type);
      }
    };
    withTx(this.db, () => {
      const dailyTable = this.db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='companion_bond_daily'").get();
      if (/<=\s*(?:35|15)\b/.test(dailyTable.sql)) {
        this.db.exec(`
          ${bondDailyTable('companion_bond_daily_new')}
          INSERT INTO companion_bond_daily_new
            (companion_id, day_key, total_points, cowork_points, presence_points, interaction_points, minigame_points, updated_at)
          SELECT companion_id, day_key, total_points, cowork_points, presence_points, interaction_points, minigame_points, updated_at
          FROM companion_bond_daily;
          DROP TABLE companion_bond_daily;
          ALTER TABLE companion_bond_daily_new RENAME TO companion_bond_daily;
        `);
      }
      if (!this.db.prepare('PRAGMA table_info(companion_interaction_receipts)').all().some(row => row.name === 'requested_episode_id')) {
        addColumns('companion_interaction_receipts', { requested_episode_id: 'TEXT' });
        this.db.exec(`UPDATE companion_interaction_receipts SET requested_episode_id=episode_id
          WHERE episode_id IS NOT NULL AND episode_id!=client_event_id`);
      }
      this.db.exec(`UPDATE companion_interaction_receipts
        SET response_json=json_remove(response_json, '$.keepsakes', '$.keepsakeCatalogVersion')
        WHERE json_type(response_json, '$.keepsakes') IS NOT NULL
           OR json_type(response_json, '$.keepsakeCatalogVersion') IS NOT NULL`);
      addColumns('companion_bonds', { pending_claude_tea: 'INTEGER NOT NULL DEFAULT 0' });
      addColumns('companion_bond_discoveries', { meta: "TEXT NOT NULL DEFAULT '{}'" });
      addColumns('request_receipts', { targets_json: "TEXT NOT NULL DEFAULT '{}'", mount_id: 'TEXT' });
      addColumns('companion_presence_state', { verified_intervals: "TEXT NOT NULL DEFAULT '[]'", settled_until_ms: 'INTEGER NOT NULL DEFAULT 0' });
      addColumns('companion_presence_windows', { lease_id: 'INTEGER NOT NULL DEFAULT 0', stopped: 'INTEGER NOT NULL DEFAULT 0' });
      this.db.exec('CREATE INDEX IF NOT EXISTS intimacy_receipt_mount ON request_receipts(scope,mount_id,request_id)');
      for (const row of this.db.prepare('SELECT c.*, b.level FROM companions c JOIN companion_bonds b ON c.id=b.companion_id WHERE b.level>=3 AND b.archived_at IS NULL').all()) {
        this.syncKeepsakeUnlocksTx({ ...JSON.parse(row.data), id: row.id }, row.level);
      }
    });
  }

  availableId(id) {
    return !this.db.prepare('SELECT 1 FROM companions WHERE id=? UNION ALL SELECT 1 FROM retired_companion_ids WHERE companion_id=? UNION ALL SELECT 1 FROM companion_bonds WHERE companion_id=?').get(id, id, id);
  }

  allocateCompanionId(preferred) {
    if (preferred && this.availableId(preferred)) return preferred;
    let id;
    do { id = 'c_' + randomUUID(); } while (!this.availableId(id));
    return id;
  }

  activeCompanion(id) {
    if (typeof id !== 'string' || !idPattern.test(id)) return null;
    return this.db.prepare('SELECT * FROM companions WHERE id=? AND NOT EXISTS (SELECT 1 FROM retired_companion_ids WHERE companion_id=?)').get(id, id);
  }

  ensureTx(id, iso) {
    this.db.prepare('INSERT OR IGNORE INTO companion_bonds(companion_id,first_met_at,last_active_at) VALUES(?,?,?)').run(id, iso, iso);
  }

  handleCompanionDeletedTx(companion, clearBond) {
    const iso = new Date(this.now()).toISOString();
    const id = companion.id;
    const key = companion.builtinKey || id;
    this.db.prepare('INSERT INTO retired_companion_ids VALUES(?,?,?,?)').run(id, iso, Number(clearBond), companion.name || '');
    if (defaultKeys.includes(key.replace(/^default_/, '')) && key.startsWith('default_')) {
      const setting = 'world.deletedDefaultCompanions';
      this.store.setSetting(setting, [...new Set([...this.store.setting(setting, []), key])]);
    }
    const keepsakes = this.db.prepare("SELECT unlock_key,meta FROM companion_bond_unlocks WHERE companion_id=? AND kind='keepsake'").all(id);
    if (keepsakes.length) {
      this.bumpKeepsakeCatalogTx();
      if (!clearBond) for (const row of keepsakes) {
        const item = { ...JSON.parse(row.meta), companionName: companion.name };
        this.db.prepare('UPDATE companion_bond_unlocks SET meta=? WHERE companion_id=? AND unlock_key=?').run(JSON.stringify(item), id, row.unlock_key);
      }
    }
    if (clearBond) {
      this.db.prepare('DELETE FROM companion_interaction_receipts WHERE companion_id=?').run(id);
      this.db.prepare('DELETE FROM companion_bonds WHERE companion_id=?').run(id);
    }
    else this.db.prepare('UPDATE companion_bonds SET archived_at=?,snapshot_name=?,revision=revision+1 WHERE companion_id=?').run(iso, companion.name || '', id);
    this.db.prepare('DELETE FROM companion_bond_pending WHERE companion_id=?').run(id);
    this.db.prepare('DELETE FROM companion_presence_leases WHERE companion_id=?').run(id);
  }

  bumpKeepsakeCatalogTx() {
    this.store.setSetting(catalogSetting, this.store.setting(catalogSetting, 0) + 1);
  }

  syncKeepsakeUnlocksTx(companion, level = this.summary(companion.id)?.level, iso = new Date(this.now()).toISOString()) {
    if (!(level >= 3)) return false;
    const existing = new Map(this.db.prepare("SELECT unlock_key,meta FROM companion_bond_unlocks WHERE companion_id=? AND kind='keepsake'").all(companion.id)
      .map(row => [row.unlock_key, row.meta]));
    const upsert = this.db.prepare(`INSERT INTO companion_bond_unlocks VALUES(?,?,'keepsake',?,?)
      ON CONFLICT(companion_id,unlock_key) DO UPDATE SET meta=excluded.meta`);
    let changed = false;
    for (const item of companionKeepsakes(companion)) {
      const kind = keepsakeKind(companion.id, item.id);
      if (item.unlockLevel > level && !existing.has(kind)) continue;
      const meta = JSON.stringify({ ...item, kind, companionId: companion.id, companionName: companion.name });
      if (existing.get(kind) === meta) continue;
      upsert.run(companion.id, kind, iso, meta);
      changed = true;
    }
    if (changed) this.bumpKeepsakeCatalogTx();
    return changed;
  }

  keepsakeCatalog() {
    const snapshot = this.db.prepare(`SELECT COALESCE((SELECT value FROM settings WHERE key=?),'0') AS version,
      (SELECT json_group_array(json(meta)) FROM (
        SELECT meta FROM companion_bond_unlocks WHERE kind='keepsake' ORDER BY unlock_key
      )) AS items`).get(catalogSetting);
    return { keepsakes: JSON.parse(snapshot.items), keepsakeCatalogVersion: JSON.parse(snapshot.version) };
  }

  unlocks(id) {
    return this.db.prepare('SELECT unlock_key AS key,kind,unlocked_at AS unlockedAt FROM companion_bond_unlocks WHERE companion_id=? ORDER BY unlocked_at,unlock_key').all(id);
  }

  summary(id, date = new Date(this.now()), companion = this.activeCompanion(id)) {
    const row = this.db.prepare('SELECT * FROM companion_bonds WHERE companion_id=?').get(id);
    if (!row && !companion) return null;
    const daily = this.db.prepare('SELECT * FROM companion_bond_daily WHERE companion_id=? AND day_key=?').get(id, localDay(date));
    const level = row?.level ?? 1;
    const companionData = companion && JSON.parse(companion.data);
    const identity = stableCompanionIdentity({ id, builtinKey: companionData?.builtinKey });
    const personality = resolvePersonality(companionData?.bondPack, identity);
    const memoryRows = this.db.prepare(`SELECT discovery_key AS key, discovered_at, meta
      FROM companion_bond_discoveries WHERE companion_id=? ORDER BY discovered_at, key`).all(id)
      .map(item => ({ key: memoryBase(item.key), detail: { ...JSON.parse(item.meta), discoveredAt: item.discovered_at,
        ...(item.key.startsWith('dodge:') ? { personality: item.key.slice(6) } : {}),
      } }));
    const memories = memoryRows.filter((item, index, all) => Object.hasOwn(BOND_DISCOVERIES, item.key) &&
        all.findIndex(other => other.key === item.key) === index);
    return {
      points: row?.points ?? 0, level, stageName: BOND_LEVELS[level - 1].name,
      nextLevelPoints: BOND_LEVELS[level]?.points ?? null,
      levelStartPoints: BOND_LEVELS[level - 1].points,
      todayPoints: daily?.total_points ?? 0, dailyCap,
      todayBuckets: Object.fromEntries(dailySources.map(key => [key, daily?.[key + '_points'] ?? 0])),
      coWorkCount: row?.co_work_count ?? 0, interactionCount: row?.interaction_count ?? 0,
      presenceMinutes: row?.presence_minutes ?? 0, minigameCount: row?.minigame_count ?? 0,
      revision: row?.revision ?? 0, firstMetAt: row?.first_met_at ?? companion?.created ?? null,
      lastActiveAt: row?.last_active_at ?? null, archivedAt: row?.archived_at ?? null,
      callUser: resolveCallUser(companionData?.bondPack, level, identity),
      identity: identity ?? null, personality,
      unlocks: this.unlocks(id),
      discoveries: memories.map(item => item.key).sort(),
      discoveryDetails: Object.fromEntries(memories.map(item => [item.key, item.detail])),
      memoryPhotos: memoryRows.flatMap(({ key, detail: { snapshot, locationName, roomName, discoveredAt } }) =>
        snapshot ? [{ key, snapshot, locationName: locationName || roomName, discoveredAt }] : []),
    };
  }

  busyCompanionIds() {
    const ids = new Set(this.busyWorkflowCompanions?.() || []);
    const bindings = this.store.setting('world.chatCompanions', {}) || {};
    const owners = new Map();
    const providerOwner = row => {
      if (row.world_visible === 0) return;
      if (!owners.has(row.provider)) owners.set(row.provider, this.providerWorkOwner?.(row.provider));
      return owners.get(row.provider);
    };
    for (const row of this.db.prepare(`SELECT m.chat_id, m.details, coalesce(m.provider, c.provider) AS provider, c.world_visible, c.options FROM messages m
      JOIN chats c ON c.id=m.chat_id WHERE m.role='assistant'
      AND m.status IN ('running','editingFiles','queued','asking','awaiting-approval')`).all()) {
      const details = JSON.parse(row.details);
      const desk = JSON.parse(row.options).desk;
      const id = details.companionId || (desk ? desk.companionId : bindings[row.chat_id] ||
        (!details.workflowRun && providerOwner(row)));
      if (id) ids.add(id);
      for (const step of details.workflowRun?.steps || []) {
        if (step.companionId && ['running','queued','asking','editingFiles','awaiting-approval'].includes(step.status)) ids.add(step.companionId);
      }
    }
    for (const row of this.db.prepare(`SELECT q.chat_id, q.details, q.provider, c.world_visible, c.options FROM queued_messages q
      JOIN chats c ON c.id=q.chat_id WHERE q.state IN ('queued','dispatching','steering')`).all()) {
      const details = JSON.parse(row.details);
      if (details.workflow || details.collab) {
        for (const id of this.queuedSeatCompanions?.(details,row.chat_id) || []) if (id) ids.add(id);
      } else {
        const desk = JSON.parse(row.options).desk;
        const id = desk ? desk.companionId : details.companion?.id || bindings[row.chat_id] || providerOwner(row);
        if (id) ids.add(id);
      }
    }
    return [...ids].sort();
  }

  busySnapshot() {
    const snapshot = this.store.setting(busySetting, initialBusy);
    if (this.db.isTransaction) return snapshot;
    const sameIds = (ids, previous) => ids.length === previous.busyCompanionIds.length &&
      ids.every((id, index) => id === previous.busyCompanionIds[index]);
    const ids = this.busyCompanionIds();
    if (sameIds(ids, snapshot)) return snapshot;
    const next = withTx(this.db, () => {
      const previous = this.store.setting(busySetting, initialBusy);
      const busyCompanionIds = this.busyCompanionIds();
      if (sameIds(busyCompanionIds, previous)) return previous;
      const updated = { busyCompanionIds, busyVersion: previous.busyVersion + 1 };
      this.store.setSetting(busySetting, updated);
      return updated;
    });
    if (next.busyVersion > snapshot.busyVersion) this.broadcast('world-busy', next);
    return next;
  }

  state() {
    const date = new Date(this.now());
    const companions = this.db.prepare('SELECT * FROM companions WHERE id NOT IN (SELECT companion_id FROM retired_companion_ids)').all();
    return {
      bonds: Object.fromEntries(companions.map(row => [row.id, this.summary(row.id, date, row)])),
      ...this.keepsakeCatalog(),
      config: { levels: BOND_LEVELS, dailyCap, buckets: bucketLimits },
    };
  }

  detail(id) {
    if (!idPattern.test(id)) throw error('伙伴标识无效');
    const bond = this.summary(id);
    if (!bond) throw error('伙伴不存在', 404);
    return { bond, unlocks: bond.unlocks, keepsakes: this.keepsakeCatalog().keepsakes.filter(item => item.companionId === id), recentEvents: this.db.prepare(
      'SELECT * FROM companion_bond_events WHERE companion_id=? ORDER BY created_at DESC,rowid DESC LIMIT 30',
    ).all(id) };
  }

  publish(update) {
    if (!update?.bond || this.db.isTransaction) return;
    try { this.broadcast('intimacy', update); } catch {}
  }

  publishDeletion(companionId) {
    if (this.db.isTransaction) return;
    try { this.broadcast('intimacy', { companionId, bond: null, deleted: true, ...this.keepsakeCatalog() }); } catch {}
  }

  sceneHasCompanion(id) {
    const saved=this.store.setting('world.sceneLayout',null);
    if(saved)return Array.isArray(saved.residents)&&saved.residents.some(item=>item.companionId===id);
    return this.sceneRoster?.().some(item=>item.companionId===id)??false;
  }

  requireSceneCompanion(id) {
    if(!this.activeCompanion(id)||!this.sceneHasCompanion(id))throw error('伙伴尚未在小星球出场',403);
  }

  awardTx({ companionId: id, source, subType = '', roomId = null, runId = null, delta, dedupeKey,
    includeCatalog = true, meta = {} }, date = new Date(this.now())) {
    const companion = this.activeCompanion(id);
    if (!companion) return noAward('companion_retired');
    if (this.db.prepare('SELECT 1 FROM companion_bond_events WHERE dedupe_key=?').get(dedupeKey)) return noAward('duplicate');
    const iso = date.toISOString(), day = localDay(date);
    this.ensureTx(id, iso);
    const row = this.db.prepare('SELECT * FROM companion_bonds WHERE companion_id=?').get(id);
    if (row.archived_at) return noAward('companion_retired');
    const remainingCapacity = Math.max(0, maxBondPoints - row.points);
    let appliedDelta = Math.max(0, Math.min(delta, remainingCapacity));
    if (source !== 'milestone') {
      this.db.prepare('INSERT OR IGNORE INTO companion_bond_daily(companion_id,day_key,updated_at) VALUES(?,?,?)').run(id, day, iso);
      const daily = this.db.prepare('SELECT total_points FROM companion_bond_daily WHERE companion_id=? AND day_key=?').get(id, day);
      appliedDelta = Math.max(0, Math.min(appliedDelta, dailyCap - daily.total_points));
      const bucket = source + '_points';
      this.db.prepare('UPDATE companion_bond_daily SET total_points=total_points+?,' + bucket +
        '=' + bucket + '+?,updated_at=? WHERE companion_id=? AND day_key=?').run(appliedDelta, appliedDelta, iso, id, day);
    }
    const writeEvent = this.db.prepare('INSERT INTO companion_bond_events VALUES(?,?,?,?,?,?,?,?,?,?,?,?)');
    writeEvent.run(randomUUID(), dedupeKey, id, source, subType, roomId, runId, delta, appliedDelta, day, JSON.stringify(meta), iso);

    const counts = {
      cowork: row.co_work_count + Number(source === 'cowork'),
      interaction: row.interaction_count + Number(source === 'interaction'),
      presence: row.presence_minutes + 5 * Number(source === 'presence'),
      minigame: row.minigame_count + Number(source === 'minigame'),
    };
    const milestones = [];
    if (source === 'cowork') {
      if (counts.cowork === 1) milestones.push(['first_cowork', 15]);
      if (counts.cowork === 10) milestones.push(['cowork_10', 20]);
      if (counts.cowork === 50) milestones.push(['cowork_50', 40]);
      const hour = date.getHours();
      if (hour < 5) milestones.push(['late_night_cowork', 15]);
    }
    if (source === 'interaction' && counts.interaction === 1) milestones.push(['first_interaction', 5]);

    let points = Math.min(maxBondPoints, row.points + appliedDelta);
    const unlock = this.db.prepare('INSERT OR IGNORE INTO companion_bond_unlocks VALUES(?,?,?,?,?)');
    for (const [key, bonus] of milestones) {
      if (!unlock.run(id, key, 'milestone', iso, '{}').changes) continue;
      const appliedBonus = Math.max(0, Math.min(bonus, maxBondPoints - points));
      writeEvent.run(randomUUID(), 'milestone:' + id + ':' + key, id, 'milestone', key, roomId, runId, bonus, appliedBonus, day, '{}', iso);
      points += appliedBonus;
    }
    const level = BOND_LEVELS.findLast(stage => stage.points <= points).level;
    for (let stage = row.level + 1; stage <= level; stage++) unlock.run(id, 'level_' + stage, 'level', iso, '{}');
    this.db.prepare('UPDATE companion_bonds SET points=?,level=?,co_work_count=?,interaction_count=?,presence_minutes=?,minigame_count=?,last_active_at=?,revision=revision+1 WHERE companion_id=?')
      .run(points, level, counts.cowork, counts.interaction, counts.presence, counts.minigame, iso, id);
    if (level > row.level) this.syncKeepsakeUnlocksTx({ ...JSON.parse(companion.data), id }, level, iso);
    return { ok: true, companionId: id, roomId, appliedDelta, ...(includeCatalog ? this.keepsakeCatalog() : {}), bond: this.summary(id, date, companion), prevLevel: row.level, leveledUp: level > row.level };
  }

  interact({ companionId, action, clientEventId, episodeId, yielded, movedDistance, outcome } = {}, { lightChat = false } = {}) {
    const config = lightChat && action === 'light_chat' ? lightChatAward : Object.hasOwn(actions, action) && actions[action];
    const validId = value => typeof value === 'string' && idPattern.test(value);
    if (!config || ((config[2] || clientEventId != null) && !validId(clientEventId)) ||
        (episodeId != null && !validId(episodeId))) throw error('互动参数无效');
    let replay = false;
    const result = withTx(this.db, () => {
      if (!this.activeCompanion(companionId)) throw error('伙伴尚未在小星球出场', 403);
      const date = new Date(this.now());
      const iso = date.toISOString();
      this.db.prepare('DELETE FROM companion_interaction_receipts WHERE created_at<?')
        .run(new Date(+date - 7 * 86_400_000).toISOString());
      const prior = clientEventId && this.db.prepare('SELECT * FROM companion_interaction_receipts WHERE client_event_id=?').get(clientEventId);
      if (prior) {
        if (prior.companion_id !== companionId || prior.action !== action ||
            prior.requested_episode_id !== (episodeId ?? null)) throw error('互动请求已绑定其他操作', 409);
        replay = true;
        return { ...JSON.parse(prior.response_json), ...this.keepsakeCatalog() };
      }
      this.requireSceneCompanion(companionId);
      const [delta, cooldown, minLevel = 1] = config;
      const dedupeKey = 'interaction:' + companionId + ':' + (clientEventId || randomUUID());
      const latest = this.db.prepare("SELECT created_at FROM companion_bond_events WHERE companion_id=? AND source='interaction' AND sub_type IN (?,?) ORDER BY created_at DESC LIMIT 1").get(companionId, action, action === 'tietie' ? 'hug' : action);
      const episode = minLevel > 1 ? episodeId || clientEventId : null;
      const settled = episode && this.db.prepare('SELECT 1 FROM companion_interaction_receipts WHERE companion_id=? AND episode_id=?').get(companionId, episode);
      let update;
      if (action === 'nudge' && (yielded !== true || !Number.isFinite(movedDistance) || movedDistance <= .01 || outcome === 'blocked')) update = noAward('no_movement');
      else if (minLevel > 1 && this.summary(companionId).level < minLevel) update = noAward('level_locked');
      else if (settled) update = noAward('episode_settled');
      else if (latest && +date - Date.parse(latest.created_at) < cooldown) update = noAward('cooldown');
      else if (minLevel > 1 && this.db.prepare(`SELECT 1 FROM companion_bond_events WHERE companion_id=?
        AND source='interaction' AND sub_type IN ('snuggle','hug','comfort','tietie') AND created_at>?`)
        .get(companionId, new Date(+date - 8000).toISOString())) update = noAward('cooldown');
      else update = this.awardTx({ companionId, source: 'interaction', subType: action, delta, dedupeKey, includeCatalog: false }, date);
      if (clientEventId) this.db.prepare(`INSERT INTO companion_interaction_receipts
        (client_event_id,companion_id,room_id,action,episode_id,response_json,created_at,requested_episode_id) VALUES(?,?,?,?,?,?,?,?)`)
        .run(clientEventId, companionId, 'default', action, update.bond ? episode : null, JSON.stringify(update), iso, episodeId ?? null);
      return { ...update, ...this.keepsakeCatalog() };
    });
    if (!replay) this.publish(result);
    return result;
  }

  discover({ companionId, roomId, action, details, environment, snapshot } = {}) {
    if (typeof companionId !== 'string' || !idPattern.test(companionId)) throw error('伙伴身份无效');
    const base = action;
    if (typeof base !== 'string' || !Object.hasOwn(BOND_DISCOVERIES, base)) throw error('发现记录无效');
    let savedFile;
    let update;
    try {
      update = withTx(this.db, () => {
        this.requireSceneCompanion(companionId);
        const companion = this.activeCompanion(companionId);
        const { bondPack, builtinKey } = JSON.parse(companion.data);
        const identity = stableCompanionIdentity({ id: companionId, builtinKey });
        const personality = resolvePersonality(bondPack, identity);
        if (!canCollectMemory(base, identity, personality)) {
          throw error('发现记录无效');
        }
        const date = new Date(this.now()), iso = date.toISOString();
        const bond = this.summary(companionId, date, companion);
        if (bond.discoveries.some(key => memoryBase(key) === base)) return { ok: true, inserted: false, companionId, bond };
        if (bond.level < BOND_ACTION_LEVELS[base]) return noAward('level_locked');
        if (base !== 'pat' && this.busyCompanionIds().includes(companionId)) return noAward('companion_busy');
        if (base === 'rainyTide' && !isRainyCoastalNight(environment)) return noAward('memory_trigger_unavailable');

        this.ensureTx(companionId, iso);
        const text = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
        const quote = text(details?.quote, 360), locationName = text(details?.locationName ?? details?.roomName, 100);
        const { timePhase, planetTime, weather } = details ?? {};
        const rewardPoints = BOND_DISCOVERIES[base][4];
        const meta = {
          personality, rewardPoints, ...(quote && { quote }), ...(locationName && { locationName }),
          ...(base === 'bubbleQueue' && bond.level >= 4 && details?.variant === 'familiar' && { variant: 'familiar' }),
          ...(typeof timePhase === 'string' && Object.hasOwn(MEMORY_PHASES, timePhase) && { timePhase }),
          ...(typeof planetTime === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(planetTime) && { planetTime }),
          ...(typeof weather === 'string' && Object.hasOwn(MEMORY_WEATHER, weather) && { weather }),
        };
        const insert = this.db.prepare(`INSERT OR IGNORE INTO companion_bond_discoveries
          (companion_id, discovery_key, discovered_at, meta) VALUES(?,?,?,?)`);
        if (!insert.run(companionId, action, iso, JSON.stringify(meta)).changes) {
          return { ok: true, inserted: false, companionId, bond };
        }
        if (snapshot !== undefined && snapshot !== null) {
          const { path, filename } = writeMemorySnapshot(this.dataDir, randomUUID(), snapshot);
          savedFile = path;
          meta.snapshot = filename;
          this.db.prepare('UPDATE companion_bond_discoveries SET meta=? WHERE companion_id=? AND discovery_key=?')
            .run(JSON.stringify(meta), companionId, action);
        }
        const award = this.awardTx({ companionId, roomId, source: 'milestone', subType: 'discovery:' + base,
          delta: rewardPoints, dedupeKey: 'discovery:' + companionId + ':' + base }, date);
        return { ...award, inserted: true };
      });
    } catch (err) {
      if (savedFile) try { unlinkSync(savedFile); } catch {}
      throw err;
    }
    if (update.inserted) this.publish(update);
    return update;
  }

  releasePresenceTx(windowId, companionIds, ms) {
    for (const id of companionIds) {
      this.db.prepare('DELETE FROM companion_presence_leases WHERE window_id=? AND companion_id=?').run(windowId, id);
      const observed = this.db.prepare('SELECT 1 FROM companion_presence_leases WHERE companion_id=? AND last_ping_ms>=? LIMIT 1')
        .get(id, ms - presenceLeaseMs);
      if (!observed) this.db.prepare("UPDATE companion_presence_state SET accumulated_ms=0,verified_intervals='[]' WHERE companion_id=?").run(id);
    }
  }

  reconcilePresenceTx(id, roomId, start, ms, date) {
    const prev = this.db.prepare('SELECT * FROM companion_presence_state WHERE companion_id=?').get(id);
    const intervals = JSON.parse(prev?.verified_intervals || '[]');
    const settledUntil = prev?.settled_until_ms ?? 0;
    if (start < ms && ms > settledUntil) intervals.push([Math.max(start, settledUntil), ms]);
    intervals.sort((a,b) => a[0] - b[0]);
    const verified = [];
    for (const interval of intervals) {
      const last = verified.at(-1);
      if (last && interval[0] <= last[1]) last[1] = Math.max(last[1], interval[1]);
      else verified.push(interval);
    }
    let seq = prev?.settled_seq ?? 0;
    let awardedThrough = settledUntil;
    const awards = [];
    for (const interval of verified) {
      while (interval[1] - interval[0] >= presenceAwardMs) {
        interval[0] += presenceAwardMs;
        awardedThrough = Math.max(awardedThrough, interval[0]);
        awards.push(this.awardTx({ companionId: id, source: 'presence', roomId, delta: 3,
          dedupeKey: 'presence:' + id + ':' + ++seq }, date));
      }
    }
    // Keep recent disjoint spans: a staggered lease can still verify the gap on its next ping.
    const remainder = verified.filter(([from,to]) => to > from && to >= ms - presenceLeaseMs && to > awardedThrough);
    const last = remainder.at(-1);
    this.db.prepare('INSERT INTO companion_presence_state(companion_id,last_ping_ms,accumulated_ms,settled_seq,last_room_id,verified_intervals,settled_until_ms) VALUES(?,?,?,?,?,?,?) ON CONFLICT(companion_id) DO UPDATE SET last_ping_ms=excluded.last_ping_ms,accumulated_ms=excluded.accumulated_ms,settled_seq=excluded.settled_seq,last_room_id=excluded.last_room_id,verified_intervals=excluded.verified_intervals,settled_until_ms=excluded.settled_until_ms')
      .run(id, ms, last ? last[1] - last[0] : 0, seq, roomId, JSON.stringify(remainder), awardedThrough);
    return awards;
  }

  presence({ windowId, leaseId, companionIds = [], state = 'ping', sequence = null } = {}) {
    if (typeof windowId !== 'string' || !idPattern.test(windowId) ||
        !Number.isSafeInteger(leaseId) || leaseId < 1 ||
        !['ping','stop'].includes(state) ||
        (sequence !== null && (!Number.isSafeInteger(sequence) || sequence < 1)) ||
        !Array.isArray(companionIds) || companionIds.length > 32) throw error('陪伴心跳无效');
    const ids = new Set(companionIds);
    const awards = withTx(this.db, () => {
      const ms = this.now(), date = new Date(ms), result = [];
      const window = this.db.prepare('SELECT * FROM companion_presence_windows WHERE window_id=?').get(windowId);
      if (window && (leaseId < window.lease_id || ms < window.updated_ms)) return result;
      const newLease = window?.lease_id !== leaseId;
      if (!newLease && (window.stopped ||
          (window.sequence !== null && (sequence === null || sequence <= window.sequence)))) return result;
      if (state === 'ping') for (const id of ids) this.requireSceneCompanion(id);
      // Preserve recent generation tombstones across restarts and reap absent windows without a timer.
      this.db.prepare('DELETE FROM companion_presence_windows WHERE updated_ms<?').run(ms - 86_400_000);
      const leases = this.db.prepare('SELECT companion_id,MAX(last_ping_ms) AS last_ping_ms FROM companion_presence_leases WHERE window_id=? GROUP BY companion_id').all(windowId);
      const leaving = leases.filter(row => state === 'stop' || newLease || !ids.has(row.companion_id));
      this.releasePresenceTx(windowId, leaving.map(row => row.companion_id), ms);
      this.db.prepare(`INSERT INTO companion_presence_windows(window_id,room_id,sequence,updated_ms,lease_id,stopped)
        VALUES(?,?,?,?,?,?) ON CONFLICT(window_id) DO UPDATE SET room_id=excluded.room_id,sequence=excluded.sequence,
        updated_ms=excluded.updated_ms,lease_id=excluded.lease_id,stopped=excluded.stopped`)
        .run(windowId, 'default', sequence, ms, leaseId, state === 'stop' ? 1 : 0);
      if (state === 'stop') return result;
      const previous = new Map(newLease ? [] : leases.map(row => [row.companion_id, row.last_ping_ms]));
      for (const id of ids) {
        this.ensureTx(id, date.toISOString());
        const lastPing = previous.get(id) ?? ms;
        const gap = ms - lastPing;
        const start = gap >= 0 && gap <= presenceLeaseMs ? lastPing : ms;
        result.push(...this.reconcilePresenceTx(id, 'default', start, ms, date));
        this.db.prepare('INSERT INTO companion_presence_leases VALUES(?,?,?,?) ON CONFLICT(window_id,room_id,companion_id) DO UPDATE SET last_ping_ms=excluded.last_ping_ms')
          .run(windowId, 'default', id, ms);
      }
      return result;
    });
    for (const result of awards) this.publish(result);
    return { ok: true, bonds: Object.fromEntries(awards.filter(x => x.bond).map(x => [x.companionId, x.bond])) };
  }

  coworkSettlement({ companionId, workId, roomId, runId = null, chatId, delta = 10 }, createdAt = new Date(this.now()).toISOString()) {
    if (!companionId || !workId) return null;
    return { companionId, workId, roomId: roomId === null ? 'default' : roomId ?? null, runId, ...(chatId && { chatId }), delta, createdAt, dedupeKey: 'cowork:' + workId + ':' + companionId,
      source: 'cowork', subType: '' };
  }

  queueSettlementTx(payload) {
    if (!this.activeCompanion(payload.companionId)) return;
    this.db.prepare('INSERT OR IGNORE INTO companion_bond_pending VALUES(?,?,?,?)')
      .run(payload.dedupeKey, payload.companionId, JSON.stringify(payload), payload.createdAt);
  }

  saveCompletion(save, settlements, completionKey) {
    if (!settlements.length) return save();
    // The completion itself holds the recovery receipt. Isolate the optional outbox write.
    try {
      withTx(this.db, () => {
        save();
        try {
          withTx(this.db, () => { for (const receipt of settlements) this.queueSettlementTx(receipt); });
        } catch (err) {
          if (!this.db.isTransaction) throw err;
        }
      });
    } catch {
      // A hard rollback can end the outer transaction as well. Keep the original completion usable.
      save();
    }
    return this.flushPending(completionKey);
  }

  recordCowork(details) {
    const payload = this.coworkSettlement(details);
    if (!payload || !this.activeCompanion(payload.companionId)) return;
    this.unsaved.set(payload.dedupeKey, payload);
    this.flushPending();
  }

  recoverableSettlements() {
    return this.db.prepare(
      "SELECT receipt.value AS payload FROM messages m, json_each(COALESCE(json_extract(m.details,'$.workflowRun.bondSettlements'),json_array(json_extract(m.details,'$.bondSettlement')))) receipt " +
      "WHERE m.status='complete' AND m.role='assistant' AND (json_type(m.details,'$.bondSettlement')='object' OR json_type(m.details,'$.workflowRun.bondSettlements')='array') " +
      "AND receipt.type='object' AND json_extract(receipt.value,'$.source')='cowork' " +
      "AND NOT EXISTS (SELECT 1 FROM companion_bond_events e WHERE e.dedupe_key=json_extract(receipt.value,'$.dedupeKey')) " +
      "AND EXISTS (SELECT 1 FROM companions c WHERE c.id=json_extract(receipt.value,'$.companionId')) " +
      "AND NOT EXISTS (SELECT 1 FROM retired_companion_ids r WHERE r.companion_id=json_extract(receipt.value,'$.companionId')) " +
      "ORDER BY json_extract(receipt.value,'$.createdAt'),m.rowid",
    ).all();
  }

  flushPending(completionKey) {
    if (this.db.isTransaction) return;
    let completionUpdate;
    try {
      for (const [key, payload] of this.unsaved) {
        try {
          this.queueSettlementTx(payload);
          this.unsaved.delete(key);
        } catch {}
      }
      const settle = (row, pending) => {
        try {
          const payload = JSON.parse(row.payload);
          const date = new Date(row.created_at || payload.createdAt);
          if (payload.source !== 'cowork' || !payload.dedupeKey || ![8,10].includes(payload.delta) ||
              !Number.isFinite(+date) || (!pending && payload.dedupeKey !== 'cowork:' + payload.workId + ':' + payload.companionId)) return;
          const result = withTx(this.db, () => {
            const update = this.awardTx(payload, date);
            if (pending) this.db.prepare('DELETE FROM companion_bond_pending WHERE dedupe_key=?').run(row.dedupe_key);
            return update;
          });
          const update = result?.leveledUp && payload.runId ? { ...result, completionRunId: payload.runId,
            ...(payload.chatId && { completionChatId: payload.chatId }) } : result;
          if (completionKey === payload.dedupeKey && update?.leveledUp) completionUpdate = update;
          this.publish(update);
        } catch {}
      };
      // Merge both sources by completion time so an older receipt can claim the remaining daily quota.
      const rows = [
        ...this.db.prepare('SELECT * FROM companion_bond_pending ORDER BY rowid').all().map(row => ({ row, pending: true })),
        ...this.recoverableSettlements().map(row => ({ row, pending: false })),
      ];
      for (const entry of rows) entry.time = entry.row.created_at || JSON.parse(entry.row.payload).createdAt;
      rows.sort((a,b) => String(a.time).localeCompare(String(b.time)));
      for (const {row,pending} of rows) settle(row,pending);
    } catch {}
    return completionUpdate;
  }

  collabReceiptOwner(mountId, requestId) {
    if (typeof requestId !== 'string' || !idPattern.test(requestId)) return null;
    return this.db.prepare("SELECT owner_id FROM request_receipts WHERE scope='collab' AND mount_id=? AND request_id=?").get(mountId, requestId)?.owner_id;
  }

  async request(scope, ownerId, data, run) {
    const requestId = data.requestId ?? data.clientId;
    if (requestId == null) return run(null);
    if (typeof requestId !== 'string' || !idPattern.test(requestId)) throw error('请求标识无效');
    const fields = ['text','attachments','companionId','gearId','replyTo','runRef','disableContextTools','isolated','texQuote','mentionRefs','mountId','collabId','expectedConfig'];
    const payload = Object.fromEntries(fields.filter(key => Object.hasOwn(data,key)).map(key => [key,data[key]]));
    payload.attachments ??= [];
    const hash = createHash('sha256').update(JSON.stringify(ordered(payload))).digest('hex');
    const key = JSON.stringify([scope, ownerId, requestId]);
    const workId = 'req:' + scope + ':' + ownerId + ':' + requestId;
    const previous = this.db.prepare('SELECT * FROM request_receipts WHERE scope=? AND owner_id=? AND request_id=?').get(scope, ownerId, requestId);
    const running = this.requests.get(key);
    if (previous || running) {
      if ((previous?.payload_hash ?? running.hash) !== hash) throw error('相同请求标识已被用于其他内容', 409);
      if (running) return running.result;
      return JSON.parse(previous.response_json);
    }
    let persisted = false;
    const persist = (response, targets = {}) => {
      const companionId = targets.companionId ?? (targets.seats?.length === 1 ? targets.seats[0].companionId : null);
      this.db.prepare('INSERT INTO request_receipts(scope,owner_id,request_id,payload_hash,work_id,companion_id,response_json,created_at,targets_json,mount_id) VALUES(?,?,?,?,?,?,?,?,?,?)')
        .run(scope, ownerId, requestId, hash, workId, companionId, JSON.stringify(response),
          new Date(this.now()).toISOString(), JSON.stringify(targets), targets.mountId ?? null);
      persisted = true;
    };
    const result = Promise.resolve().then(async () => {
      const response = await run(workId, persist);
      if (!persisted) persist(response);
      return response;
    });
    this.requests.set(key, { hash, result });
    try { return await result; } finally { this.requests.delete(key); }
  }

  worldMinigame(action, input) {
    if (!Object.hasOwn(minigameFields, action) || !input || typeof input !== 'object' || Array.isArray(input)) {
      throw error('玩法请求无效');
    }
    const fields = action === 'begin' && localRhythmChart(input) ? [...minigameFields.begin, 'chartJson'] :
      action === 'settle' && input.gameId === arenaGameId ? arenaSettleFields : minigameFields[action];
    if (Object.keys(input).some(key => !fields.includes(key))) return community;
    if ((action === 'begin' || action === 'settle') && !eligibleChart(input)) return community;
    const now = this.monotonic();
    this.pruneWorldMinigames(now);
    if (action === 'begin') return this.beginWorldMinigame(input, now);
    const { sessionId } = input;
    if (action === 'cancel' && sessionId === undefined) return this.cancelWorldMinigameByKey(input, now);
    if (typeof sessionId !== 'string' || !idPattern.test(sessionId)) throw error('玩法场次无效');
    const session = this.worldMinigames.get(sessionId);
    const receipt = this.worldMinigameReceipts.get(sessionId);
    if (action === 'settle' && (session || receipt) && !sameChart(session ?? receipt, input)) {
      throw error('玩法请求已绑定其他场次', 409);
    }
    if (!session) return receipt?.result ?? { ...noAward('unknown_session'), eligible: false };
    if (action === 'cancel') {
      return this.closeWorldMinigame(session, { ...noAward('cancelled'), eligible: false }, now);
    }
    if (action === 'settle') {
      if (minigameRunExpired(session, now)) return this.closeWorldMinigame(session, expiredMinigame(), now);
      return this.settleWorldMinigame(session, input, now);
    }
    return this.worldMinigameEdge(session, action, input.edgeSeq, input.attempt, now);
  }

  pruneWorldMinigames(now) {
    for (const session of this.worldMinigames.values()) {
      if (now - session.started >= minigameTotalLifetimeMs) {
        this.closeWorldMinigame(session, expiredMinigame(), now);
      }
    }
    for (const [id, receipt] of this.worldMinigameReceipts) {
      if (now - receipt.closed >= minigameReceiptLifetimeMs) this.worldMinigameReceipts.delete(id);
    }
  }

  beginWorldMinigame({ gameId, chartId, cartridgeType, companionId, clientSessionKey, paused = false, chartJson }, now) {
    if (typeof clientSessionKey !== 'string' || !idPattern.test(clientSessionKey) || typeof paused !== 'boolean') {
      throw error('玩法开局参数无效');
    }
    let rhythmChart, chartHash;
    if (cartridgeType === 'local') {
      let chart;
      try { chart = parseRhythmChart(chartJson); } catch (failure) { throw error(failure.message); }
      if (chart.id !== chartId) throw error('谱面格式无效');
      if (rhythmChartBondReason(chart)) return { ...noAward('chart_below_bond_minimum'), eligible: false };
      rhythmChart = { durationMs: chart.durationMs, noteEnds: chart.notes.map(note => note.timeMs + note.holdMs) };
      chartHash = createHash('sha256').update(chartJson).digest('hex');
    }
    const previous = this.findWorldMinigameByKey(clientSessionKey);
    if (previous) {
      if (!sameChart(previous, { gameId, chartId, cartridgeType }) || previous.companionId !== companionId ||
          (previous.chartHash !== undefined && previous.chartHash !== chartHash) ||
          (previous.initiallyPaused !== undefined && previous.initiallyPaused !== paused)) {
        throw error('玩法请求已绑定其他场次', 409);
      }
      return previous.result?.reason === 'cancelled' ? previous.result : previous.begin;
    }
    this.requireSceneCompanion(companionId);
    let replaced, stale;
    for (const session of this.worldMinigames.values()) {
      if (session.companionId === companionId) {
        if (!minigameRunExpired(session, now)) return { ...noAward('session_in_progress'), eligible: false };
        replaced = session;
      } else if (!stale && minigameRunExpired(session, now)) {
        stale = session;
      }
    }
    if (this.worldMinigames.size >= maxLiveMinigames) {
      replaced ??= stale;
      if (!replaced) return { ...noAward('session_capacity'), eligible: false };
    }
    if (gameId === rhythmGameId) rhythmChart ??= loadOfficialRhythmChart(chartId);
    if (replaced) this.closeWorldMinigame(replaced, expiredMinigame(), now);
    const sessionId = randomUUID();
    const begin = { ok: true, eligible: true, sessionId };
    this.worldMinigames.set(sessionId, { begin, gameId, chartId, cartridgeType, hostSource: cartridgeType === 'local' ? 'local-rhythm' : 'official-host', companionId,
      rhythmChart, chartHash, clientSessionKey, started: now, initiallyPaused: paused, activeSince: paused ? null : now,
      activeMs: 0, edgeSeq: 0, resumeSequence: undefined, lastAttempt: 0 });
    return begin;
  }

  worldMinigameEdge(session, action, edgeSeq, attempt, now) {
    if (attempt !== undefined && (!Number.isSafeInteger(attempt) || attempt < 1 || edgeSeq === undefined)) {
      throw error('玩法时钟尝试号无效');
    }
    if (edgeSeq !== undefined) {
      if (!Number.isSafeInteger(edgeSeq) || edgeSeq < 1) throw error('玩法时钟序号无效');
      if (edgeSeq > session.edgeSeq + 1) throw error('玩法时钟序号不连续', 409);
    }
    if (action === 'resume' && edgeSeq !== undefined && edgeSeq === session.edgeSeq && edgeSeq === session.resumeSequence) {
      // Only a newer attempt can discard the interval awaiting confirmation.
      if (attempt > session.lastAttempt) {
        session.activeSince = now;
        session.lastAttempt = attempt;
      }
    } else if (minigameRunExpired(session, now)) {
      return expiredMinigame();
    } else if (edgeSeq === undefined || edgeSeq > session.edgeSeq) {
      if (action === 'pause') {
        session.activeMs += minigameRunMs(session, now);
        session.activeSince = null;
        session.resumeSequence = undefined;
      } else if (session.activeSince === null) {
        session.activeSince = now;
        session.resumeSequence = edgeSeq;
        session.lastAttempt = attempt ?? 0;
      }
      session.edgeSeq = edgeSeq ?? session.edgeSeq;
    }
    return { ok: true, eligible: true, paused: session.activeSince === null, edgeSeq: session.edgeSeq };
  }

  closeWorldMinigame(session, result, now) {
    const { begin, gameId, chartId, cartridgeType, companionId, roomId, clientSessionKey, initiallyPaused, chartHash } = session;
    this.worldMinigames.delete(begin.sessionId);
    this.cacheWorldMinigameReceipt(begin.sessionId, { begin, gameId, chartId, cartridgeType, companionId, roomId, clientSessionKey, initiallyPaused,
      chartHash, result, closed: now });
    return result;
  }

  cacheWorldMinigameReceipt(key, receipt) {
    this.worldMinigameReceipts.set(key, receipt);
    while (this.worldMinigameReceipts.size > maxMinigameReceipts) {
      this.worldMinigameReceipts.delete(this.worldMinigameReceipts.keys().next().value);
    }
  }

  findWorldMinigameByKey(clientSessionKey) {
    for (const sessions of [this.worldMinigames, this.worldMinigameReceipts]) {
      for (const session of sessions.values()) if (session.clientSessionKey === clientSessionKey) return session;
    }
  }

  cancelWorldMinigameByKey(input, now) {
    const { clientSessionKey, companionId } = input;
    const legacy = ['gameId', 'chartId', 'cartridgeType', 'paused'].every(key => !Object.hasOwn(input, key));
    const identity = legacy ? { gameId: rhythmGameId, chartId: officialRhythmChartId, cartridgeType: 'official' } : input;
    if (!eligibleChart(identity) || (!legacy && typeof input.paused !== 'boolean')) throw error('玩法取消参数无效');
    const { gameId, chartId, cartridgeType } = identity;
    if (typeof clientSessionKey !== 'string' || !idPattern.test(clientSessionKey)) throw error('玩法场次无效');
    const session = this.findWorldMinigameByKey(clientSessionKey);
    const result = { ...noAward('cancelled'), eligible: false };
    if (session) {
      if (!sameChart(session, identity) || session.companionId !== companionId ||
          (!legacy && session.initiallyPaused !== undefined && session.initiallyPaused !== input.paused)) {
        throw error('玩法请求已绑定其他场次', 409);
      }
      return session.result ?? this.closeWorldMinigame(session, result, now);
    }
    this.requireSceneCompanion(companionId);
    // pagehide can send cancellation before the earlier begin body reaches the host.
    this.cacheWorldMinigameReceipt('cancel:' + clientSessionKey,
      { begin: result, result, gameId, chartId, cartridgeType, initiallyPaused: input.paused, companionId, clientSessionKey, closed: now });
    return result;
  }

  settleWorldMinigame(session, { activePlayMs, notesHit, completed, actionsHit, outcome }, now) {
    const { begin, gameId, chartId, hostSource, companionId } = session;
    const arena = gameId === arenaGameId;
    const hits = arena ? actionsHit : notesHit;
    if (!Number.isFinite(activePlayMs) || activePlayMs < 0 || !Number.isSafeInteger(hits) || hits < 0 ||
        typeof completed !== 'boolean' || (arena && !['win', 'lose', 'draw'].includes(outcome))) throw error('玩法战绩无效');
    const chart = session.rhythmChart;
    const duration = chart?.durationMs ?? 180_000;
    const serverActiveMs = Math.floor(session.activeMs + minigameRunMs(session, now));
    const reject = reason => this.closeWorldMinigame(session, { ...noAward(reason), eligible: false, serverActiveMs }, now);
    const minDuration = arena ? 20_000 : minimumPlayMs;
    if (serverActiveMs < minDuration || activePlayMs < minDuration) return reject('duration_too_short');
    if (activePlayMs > serverActiveMs + clientClockToleranceMs || activePlayMs > duration + clientClockToleranceMs) {
      return reject('invalid_active_play_time');
    }
    if (hits < (arena ? 6 : minimumNotesHit)) return reject('insufficient_participation');
    if (arena) {
      if (!completed) return reject('completion_too_short');
      if (hits > Math.floor(activePlayMs / 350) + 4) return reject('invalid_action_count');
    } else {
      const possibleNotes = chart.noteEnds.filter(timeMs => timeMs <= Math.min(serverActiveMs, activePlayMs) + 165).length;
      if (notesHit > possibleNotes) return reject('invalid_note_count');
      if (completed && activePlayMs < duration * .95) return reject('completion_too_short');
    }
    if (!this.sceneHasCompanion(companionId)) return reject('companion_not_in_scene');
    const update = withTx(this.db, () => this.awardTx({
      companionId, source: 'minigame', subType: gameId, delta: completed ? 10 : 5,
      dedupeKey: 'minigame:' + gameId + ':' + begin.sessionId + ':' + companionId, includeCatalog: false,
      meta: { hostSource, chartId, serverActiveMs, activePlayMs, completed, ...(arena ? { actionsHit, outcome } : { notesHit }) },
    }));
    const result = this.closeWorldMinigame(session, { ...update, eligible: !!update.bond, serverActiveMs,
      ...(update.bond && !update.appliedDelta ? { reason: update.bond.points >= maxBondPoints ? 'max_points_reached' : 'daily_cap_reached' } : {}) }, now);
    this.publish(update.leveledUp ? { ...update, ...this.keepsakeCatalog() } : update);
    return result;
  }

  beginOfficialMinigameSession({ gameId, companionId, roomId, hostSource, cartridgeType } = {}) {
    if (hostSource !== 'official-host' || cartridgeType === 'community' || !officialGames.has(gameId)) return community;
    this.requireSceneCompanion(companionId);
    const sessionId = randomUUID();
    this.sessions.set(sessionId, { gameId, companionId, roomId, started: this.monotonic() });
    return { ok: true, eligible: true, sessionId };
  }

  finishOfficialMinigameSession(sessionId, { completed } = {}) {
    const session = this.sessions.get(sessionId);
    if (!session) return { ...noAward('unknown_session'), eligible: false };
    if (session.result) return session.result;
    const { gameId, companionId, roomId, started } = session;
    if (this.monotonic() - started < 30_000) {
      return session.result = { ...noAward('duration_too_short'), eligible: false };
    }
    const update = withTx(this.db, () => this.awardTx({
      companionId, roomId, source: 'minigame', subType: gameId, delta: completed === true ? 10 : 5,
      dedupeKey: 'minigame:' + gameId + ':' + sessionId + ':' + companionId,
    }));
    session.result = { ...update, eligible: !!update.bond };
    this.publish(update);
    return session.result;
  }

  settleOfficialMinigame({ hostSource, cartridgeType, gameId, sessionId, completed } = {}) {
    if (hostSource !== 'official-host' || cartridgeType === 'community' || !officialGames.has(gameId)) return community;
    if (this.sessions.get(sessionId)?.gameId !== gameId) return { ...noAward('unknown_session'), eligible: false };
    return this.finishOfficialMinigameSession(sessionId, { completed });
  }
}
