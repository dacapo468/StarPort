export const dailyCap = 70;
export const maxBondPoints = 9_999_999;

export function bondDailyTable(name) {
  return `CREATE TABLE IF NOT EXISTS ${name} (
  companion_id TEXT NOT NULL REFERENCES companion_bonds(companion_id) ON DELETE CASCADE,
  day_key TEXT NOT NULL,
  total_points INTEGER NOT NULL DEFAULT 0 CHECK (total_points >= 0 AND total_points <= ${dailyCap}),
  cowork_points INTEGER NOT NULL DEFAULT 0 CHECK (cowork_points >= 0 AND cowork_points <= ${dailyCap}),
  presence_points INTEGER NOT NULL DEFAULT 0 CHECK (presence_points >= 0 AND presence_points <= ${dailyCap}),
  interaction_points INTEGER NOT NULL DEFAULT 0 CHECK (interaction_points >= 0 AND interaction_points <= ${dailyCap}),
  minigame_points INTEGER NOT NULL DEFAULT 0 CHECK (minigame_points >= 0 AND minigame_points <= ${dailyCap}),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (companion_id, day_key)
);`;
}

export const intimacySchema = `
-- 1. 个人羁绊总览（严格绑定持久 companion_id；不设对 companions(id) 的 ON DELETE CASCADE，
--    以便彻底删除伙伴时按用户选择归档保留或清空；revision 单调递增供客户端版本合并）
CREATE TABLE IF NOT EXISTS companion_bonds (
  companion_id TEXT PRIMARY KEY,
  points INTEGER NOT NULL DEFAULT 0 CHECK (points >= 0),
  level INTEGER NOT NULL DEFAULT 1 CHECK (level BETWEEN 1 AND 5),
  co_work_count INTEGER NOT NULL DEFAULT 0 CHECK (co_work_count >= 0),
  interaction_count INTEGER NOT NULL DEFAULT 0 CHECK (interaction_count >= 0),
  presence_minutes INTEGER NOT NULL DEFAULT 0 CHECK (presence_minutes >= 0),
  minigame_count INTEGER NOT NULL DEFAULT 0 CHECK (minigame_count >= 0),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  first_met_at TEXT NOT NULL,
  last_active_at TEXT NOT NULL,
  archived_at TEXT DEFAULT NULL,
  snapshot_name TEXT NOT NULL DEFAULT '',
  pending_claude_tea INTEGER NOT NULL DEFAULT 0
);

-- 2. 去重事件流水（以 companion_bonds 为外键；room_id/run_id 仅存历史引用，不设对 groups/chats 外键，防删房丢档）
CREATE TABLE IF NOT EXISTS companion_bond_events (
  id TEXT PRIMARY KEY,
  dedupe_key TEXT NOT NULL UNIQUE,
  companion_id TEXT NOT NULL REFERENCES companion_bonds(companion_id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('cowork','presence','interaction','minigame','milestone')),
  sub_type TEXT NOT NULL DEFAULT '',
  room_id TEXT DEFAULT NULL,
  run_id TEXT DEFAULT NULL,
  requested_delta INTEGER NOT NULL CHECK (requested_delta >= 0),
  applied_delta INTEGER NOT NULL CHECK (applied_delta >= 0),
  day_key TEXT NOT NULL,
  meta TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS companion_bond_events_comp_time
  ON companion_bond_events(companion_id, created_at DESC);
CREATE INDEX IF NOT EXISTS companion_bond_events_comp_action
  ON companion_bond_events(companion_id, source, sub_type, created_at DESC);

-- 3. 本地日历日共享上限（里程碑不计入本表）
${bondDailyTable('companion_bond_daily')}

-- 4. 全局解锁记录（等级、里程碑及后续 M2/M3 摆件/纪念稳定 ID）
CREATE TABLE IF NOT EXISTS companion_bond_unlocks (
  companion_id TEXT NOT NULL REFERENCES companion_bonds(companion_id) ON DELETE CASCADE,
  unlock_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('level','milestone','keepsake','moment')),
  unlocked_at TEXT NOT NULL,
  meta TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (companion_id, unlock_key)
);

CREATE TABLE IF NOT EXISTS companion_bond_discoveries (
  companion_id TEXT NOT NULL REFERENCES companion_bonds(companion_id) ON DELETE CASCADE,
  discovery_key TEXT NOT NULL,
  discovered_at TEXT NOT NULL,
  meta TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (companion_id, discovery_key)
);

-- 5. 已退役伙伴 ID 黑名单（彻底删除后永久停用，防止任何默认播种/手动重建复用旧 ID 串档）
CREATE TABLE IF NOT EXISTS retired_companion_ids (
  companion_id TEXT PRIMARY KEY,
  retired_at TEXT NOT NULL,
  cleared INTEGER NOT NULL DEFAULT 0 CHECK (cleared IN (0, 1)),
  snapshot_name TEXT NOT NULL DEFAULT ''
);

-- 6. 按作用域命名空间隔离的请求幂等凭据（直发/点名/工作流/协作防重放与载荷冲突 409）
CREATE TABLE IF NOT EXISTS request_receipts (
  scope TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  work_id TEXT NOT NULL,
  companion_id TEXT DEFAULT NULL,
  response_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  targets_json TEXT NOT NULL DEFAULT '{}',
  mount_id TEXT DEFAULT NULL,
  PRIMARY KEY (scope, owner_id, request_id)
);

-- 7. 最小待结算发件箱（已完成共事记录随消息/卡片落盘，异常后按原去重键补结，绝不拖垮主业务）
CREATE TABLE IF NOT EXISTS companion_bond_pending (
  dedupe_key TEXT PRIMARY KEY,
  companion_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- 8. 连续同屏陪伴区间累计状态（按伙伴合并多窗口重叠区间，仅满连续 5 分钟才结算一次）
CREATE TABLE IF NOT EXISTS companion_presence_state (
  companion_id TEXT PRIMARY KEY REFERENCES companion_bonds(companion_id) ON DELETE CASCADE,
  last_ping_ms INTEGER NOT NULL,
  accumulated_ms INTEGER NOT NULL DEFAULT 0 CHECK (accumulated_ms >= 0),
  settled_seq INTEGER NOT NULL DEFAULT 0 CHECK (settled_seq >= 0),
  last_room_id TEXT DEFAULT NULL,
  verified_intervals TEXT NOT NULL DEFAULT '[]',
  settled_until_ms INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS companion_presence_windows (
  window_id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  sequence INTEGER,
  updated_ms INTEGER NOT NULL,
  lease_id INTEGER NOT NULL DEFAULT 0,
  stopped INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS companion_presence_windows_expiry ON companion_presence_windows(updated_ms);
CREATE TABLE IF NOT EXISTS companion_presence_leases (
  window_id TEXT NOT NULL REFERENCES companion_presence_windows(window_id) ON DELETE CASCADE,
  room_id TEXT NOT NULL,
  companion_id TEXT NOT NULL REFERENCES companion_bonds(companion_id) ON DELETE CASCADE,
  last_ping_ms INTEGER NOT NULL,
  PRIMARY KEY (window_id, room_id, companion_id)
);
CREATE INDEX IF NOT EXISTS companion_presence_leases_partner ON companion_presence_leases(companion_id,last_ping_ms);

CREATE TABLE IF NOT EXISTS companion_interaction_receipts (
  client_event_id TEXT PRIMARY KEY,
  companion_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  action TEXT NOT NULL,
  episode_id TEXT DEFAULT NULL,
  requested_episode_id TEXT DEFAULT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS companion_interaction_receipts_created ON companion_interaction_receipts(created_at);
CREATE INDEX IF NOT EXISTS companion_interaction_receipts_companion ON companion_interaction_receipts(companion_id);
CREATE UNIQUE INDEX IF NOT EXISTS companion_interaction_episode_unique
  ON companion_interaction_receipts(companion_id, episode_id) WHERE episode_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS intimacy_active_messages ON messages(status)
WHERE role='assistant' AND status IN ('running','editingFiles','queued','asking','awaiting-approval');
CREATE INDEX IF NOT EXISTS intimacy_active_queue ON queued_messages(state)
WHERE state IN ('queued','dispatching','steering');

CREATE INDEX IF NOT EXISTS intimacy_completion_receipts ON messages(id)
WHERE status='complete' AND (json_type(details,'$.bondSettlement')='object' OR
  json_type(details,'$.workflowRun.bondSettlements')='array');
`;
